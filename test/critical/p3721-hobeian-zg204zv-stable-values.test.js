'use strict';
// Forum 140352 #2392 - HOBEIAN ZG-204ZV disappearing and fluctuating values.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const EventEmitter = require('events');

const { getSensorConfig } = require('../../drivers/presence_sensor_radar/configs.js');
const Radar = require('../../drivers/presence_sensor_radar/device.js');
const UDH = require('../../lib/UniversalDataHandler.js');
const Derived = require('../../lib/telemetry/DerivedTelemetry.js');
const Provenance = require('../../lib/telemetry/DataProvenance.js');
const batteryMod = require('../../lib/battery/UnifiedBatteryHandler.js');
const Battery = batteryMod.UnifiedBatteryHandler || batteryMod;

const ALL = ['alarm_motion', 'measure_luminance', 'alarm_human', 'measure_temperature', 'measure_humidity', 'measure_battery'];

function fake(pid = 'ZG-204ZV', initial = ALL) {
  const d = Object.create(Radar.prototype);
  const caps = new Set(initial);
  const values = {};
  const options = {};
  const store = {};
  const settings = { zb_manufacturer_name: 'HOBEIAN', zb_product_id: pid, zb_model_id: pid };
  d.log = () => {};
  d.error = () => {};
  d.driver = { id: 'presence_sensor_radar' };
  d.getSetting = (k) => settings[k];
  d.getStoreValue = (k) => store[k];
  d.setStoreValue = async (k, v) => { store[k] = v; };
  d.getData = () => ({ manufacturerName: 'HOBEIAN', modelId: pid, productId: pid });
  d.hasCapability = (c) => caps.has(c);
  d.getCapabilities = () => [...caps];
  d.getCapabilityValue = (c) => c in values ? values[c] : null;
  d.getCapabilityOptions = (c) => options[c] || {};
  d.setCapabilityOptions = async (c, o) => { options[c] = { ...options[c] || {}, ...o }; };
  d.added = [];
  d.addCapability = async (c) => { d.added.push(c); caps.add(c); };
  d.safeSetCapabilityValue = async (c, v) => { values[c] = v; };
  d._p3470FlushPendingOnWake = () => {};
  d._sendTimeSyncIfNeeded = () => {};
  d.updateRadioActivity = () => {};
  d._cachedRadarConfig = getSensorConfig('HOBEIAN', pid);
  d._getRadarConfig = () => d._cachedRadarConfig;
  d.values = values;
  d.caps = caps;
  // WHY: derived estimates (dew point) are opt-in on stable/bastien; enable them for this fixture.
  d.homey = { settings: { get: (k) => (k === 'derived_estimates' ? true : undefined) } };
  return d;
}

const BATT = { attr: 'batteryPercentageRemaining', capability: 'measure_battery', divisor: 2 };
const LUX = { attr: 'measuredValue', capability: 'measure_luminance', transform: (v) => v <= 0 || v >= 65535 ? 0 : Math.round(Math.pow(10, (v - 1) / 10000)) };

function udh(d) {
  const h = new UDH(d, { verbose: false });
  h._log = () => {};
  const events = [];
  h.on('capability', (c, v) => events.push([c, v]));
  return { h, events };
}

describe('P3721 HOBEIAN ZG-204ZV stable values', () => {
  it('is a sleepy profile that keeps the initial refresh but starts no periodic polling', () => {
    const d = fake();
    const c = d._getRadarConfig();
    assert.strictEqual(c.configName, 'ZG_204ZV_MULTISENSOR');
    assert.strictEqual(c.needsPolling, false);
    assert.strictEqual(c.luxDpPrimary, true);
    assert.strictEqual(c.dpMap[2].max, 19);
    let timeouts = 0;
    let intervals = 0;
    d.homey = { setTimeout: () => { timeouts++; }, setInterval: () => { intervals++; } };
    d._startInitializationCycle({ endpoints: { 1: { clusters: {} } } });
    assert.strictEqual(timeouts, 2);
    assert.strictEqual(intervals, 0);
  });

  it('keeps its climate, lux and battery capabilities', async () => {
    const d = fake();
    for (const c of ['measure_temperature', 'measure_humidity', 'measure_luminance', 'measure_battery']) {
      await d.removeCapability(c);
      assert.ok(d.hasCapability(c), c);
    }
  });

  it('restores missing climate capabilities from both DP entry points', async () => {
    const d = fake('ZG-204ZV', ['alarm_motion', 'alarm_human']);
    await d.onTuyaDP(111, 75);
    await d._handleDP(101, 87);
    assert.strictEqual(d.values.measure_temperature, 7.5);
    assert.strictEqual(d.values.measure_humidity, 87);
    await Promise.all([d.onTuyaDP(110, 80), d.onTuyaDP(110, 79)]);
    assert.deepStrictEqual(d.added, ['measure_temperature', 'measure_humidity', 'measure_battery']);
  });

  it('uses valid ZCL as fallback and ignores unknown ZCL sentinels', async () => {
    const d = fake();
    const { h, events } = udh(d);
    h._handleZCLAttribute('powerConfiguration', 'batteryPercentageRemaining', 150, BATT);
    h._handleZCLAttribute('powerConfiguration', 'batteryPercentageRemaining', 255, BATT);
    h._handleZCLAttribute('illuminanceMeasurement', 'measuredValue', 65535, LUX);
    h._handleZCLAttribute('illuminanceMeasurement', 'measuredValue', 10001, LUX);
    h._handleZCLAttribute('illuminanceMeasurement', 'measuredValue', 0, LUX);
    h._handleZCLReport('powerConfiguration', { batteryVoltage: 30, batterySize: 3 }, BATT);
    h._handleZCLReport('illuminanceMeasurement', { minMeasuredValue: 0, maxMeasuredValue: 65534 }, LUX);
    assert.deepStrictEqual(events, [['measure_battery', 75], ['measure_luminance', 10], ['measure_luminance', 0]]);

    const cluster = new EventEmitter();
    d.isFirstInit = () => false;
    d._setupCapabilityPollingFallback = () => {};
    const saved = d.values;
    // Listener path only: avoid boot reads by using a cluster without reporting support.
    await d._setupZCLCluster({ powerConfiguration: cluster }, ['powerConfiguration'], 'measure_battery', (v) => v === 255 ? 0 : v / 2, 'batteryPercentageRemaining');
    cluster.emit('attr.batteryPercentageRemaining', 120);
    assert.strictEqual(saved.measure_battery, 60);
    cluster.emit('attr.batteryPercentageRemaining', 255);
    assert.strictEqual(saved.measure_battery, 60);
  });

  it('prefers DP106 and DP110 once received, including real zero values', async () => {
    const d = fake();
    const { h, events } = udh(d);
    d._ensureInference = () => ({ updateLux: (v) => v });
    d._nudgeCeilingDistanceArmFromLux = () => {};
    d._smartPresenceUnderOccupiedActive = () => false;
    await d.onTuyaDP(110, 255);
    assert.ok(!d._zg204zvBatteryDpSeen);
    assert.strictEqual(d.values.measure_battery, undefined);
    await d.onTuyaDP(110, 0);
    assert.strictEqual(d.values.measure_battery, 0);
    await d.onTuyaDP(110, 64);
    await d.onTuyaDP(106, 20);
    assert.strictEqual(d.values.measure_luminance, 20);
    h._handleZCLAttribute('powerConfiguration', 'batteryPercentageRemaining', 0, BATT);
    h._handleZCLAttribute('illuminanceMeasurement', 'measuredValue', 0, LUX);
    assert.deepStrictEqual(events, []);
    const b = Object.create(Battery.prototype);
    b.device = d;
    b._updateBattery(0, false, { source: 'zcl-report-percentage' });
    assert.strictEqual(d.values.measure_battery, 64);
    await d.onTuyaDP(106, 0);
    assert.strictEqual(d.values.measure_luminance, 0);
  });

  it('leaves other radar profiles on their previous ZCL behaviour', () => {
    const d = fake('ZG-204ZM');
    const { h, events } = udh(d);
    h._handleZCLAttribute('illuminanceMeasurement', 'measuredValue', 65535, LUX);
    assert.deepStrictEqual(events, [['measure_luminance', 0]]);
  });

  it('creates the dew point in Celsius and repairs an existing unitless tile', async () => {
    const d = fake();
    const write = async (c, v, origin) => {
      await Provenance.applyProvenanceUx(d, c, origin, null);
      d.values[c] = v;
    };
    await Derived.onMeasuredClimate(d, 'measure_temperature', 7.6, write, 1000);
    await Derived.onMeasuredClimate(d, 'measure_humidity', 87, write, 1000);
    assert.strictEqual(d.getCapabilityOptions(Derived.DEW_CAP).units, '\u00b0C \u0192');

    const old = fake('ZG-204ZV', ALL.concat([Derived.DEW_CAP]));
    await old.setCapabilityOptions(Derived.DEW_CAP, { title: { en: 'Dew point' }, units: '\u0192' });
    old.values[Derived.DEW_CAP] = Derived.dewPoint(7.6, 87);
    let writes = 0;
    const noWrite = async () => { writes++; };
    await Derived.onMeasuredClimate(old, 'measure_temperature', 7.6, noWrite, 1000);
    await Derived.onMeasuredClimate(old, 'measure_humidity', 87, noWrite, 1000);
    assert.strictEqual(writes, 0);
    assert.strictEqual(old.getCapabilityOptions(Derived.DEW_CAP).units, '\u00b0C \u0192');
  });
});
