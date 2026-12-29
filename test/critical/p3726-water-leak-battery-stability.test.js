'use strict';
// Water leak sensor battery: consistent ZCL percentage across parallel RX paths.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const EventEmitter = require('events');

const Water = require('../../drivers/water_leak_sensor/device.js');
const Sensor = require('../../lib/devices/UnifiedSensorBase.js');
const UDH = require('../../lib/UniversalDataHandler.js');
const Smart = require('../../lib/managers/SmartBatteryManager.js');
const batteryMod = require('../../lib/battery/UnifiedBatteryHandler.js');
const Battery = batteryMod.UnifiedBatteryHandler || batteryMod;

const tick = () => new Promise((resolve) => setImmediate(resolve));

function fixture(driver = 'water_leak_sensor', sharedStore = {}) {
  const proto = driver === 'water_leak_sensor' ? Water.prototype : Sensor.prototype;
  const d = Object.create(proto);
  const cluster = new EventEmitter();
  const timers = [];
  const writes = [];
  const logs = [];
  const values = { measure_battery: 60, alarm_water: false };
  d.driver = { id: driver, manifest: { class: 'sensor' } };
  d.log = (m) => logs.push(String(m));
  d.error = () => {};
  d.getSetting = () => undefined;
  d.getSettings = () => ({});
  d.getStore = () => sharedStore;
  d.getStoreValue = (k) => sharedStore[k];
  d.setStoreValue = async (k, v) => { sharedStore[k] = v; };
  d.getData = () => ({});
  d.hasCapability = (c) => Object.prototype.hasOwnProperty.call(values, c);
  d.getCapabilities = () => Object.keys(values);
  d.addCapability = async (c) => { values[c] = null; };
  d.getCapabilityValue = (c) => c in values ? values[c] : null;
  d.safeSetCapabilityValue = async (c, v) => { values[c] = v; if (c === 'measure_battery') {writes.push(v);} };
  d.setCapabilityValue = d.safeSetCapabilityValue;
  d.homey = {
    setTimeout: (fn) => { timers.push(fn); return { id: timers.length }; },
    clearTimeout: () => {},
    flow: { getDeviceTriggerCard: () => null },
  };
  d.isFirstInit = () => false;
  d._setupCapabilityPollingFallback = () => {};
  d.zclNode = { endpoints: { 1: { id: 1, clusters: { powerConfiguration: cluster } } } };

  const unified = new Battery(d);
  unified.batteryType = 'CR2032';
  unified._updateVoltageHealthIntelligence = () => {};
  unified._updateHealth = () => {};
  unified._updateBatteryHealthIntelligence = () => {};
  const smart = new Smart(d);
  const udh = new UDH(d, { verbose: false });
  const events = [];
  udh.on('capability', (c, v) => { events.push(v); d.safeSetCapabilityValue(c, v); });
  const cfg = { attr: 'batteryPercentageRemaining', capability: 'measure_battery', divisor: 2 };
  cluster.on('attr.batteryPercentageRemaining', (v) => udh._handleZCLAttribute('powerConfiguration', 'batteryPercentageRemaining', v, cfg));

  async function attach() {
    await unified._setupZclBattery(d.zclNode);
    await smart._setupZCLListener();
    // Use the battery transform actually installed by the sensor driver.
    const original = d._setupZCLCluster;
    let batterySetup = null;
    d._setupZCLCluster = async (...args) => { if (args[2] === 'measure_battery') {batterySetup = args;} };
    d._setupIASZone = async () => {};
    await d._setupZCLMode(d.zclNode);
    delete d._setupZCLCluster;
    assert.ok(batterySetup);
    await original.apply(d, batterySetup);
  }
  async function flushTimers() {
    while (timers.length) {timers.shift()();}
    await tick(); await tick();
  }
  return { d, cluster, unified, smart, udh, cfg, writes, logs, values, sharedStore, events, attach, flushTimers };
}

describe('P3726 water leak sensor battery stability', () => {
  it('keeps 60 percent when voltage and percentage arrive together after restart', async () => {
    const f = fixture();
    await f.attach();
    assert.strictEqual(f.unified.lastValue, null);
    f.cluster.emit('attr.batteryVoltage', 25);
    f.cluster.emit('attr.batteryPercentageRemaining', 60);
    await tick(); await tick();
    f.cluster.emit('attr.batteryVoltage', 25);
    f.cluster.emit('attr.batteryPercentageRemaining', 60);
    await f.flushTimers();
    assert.ok(f.writes.length > 0);
    assert.deepStrictEqual([...new Set(f.writes)], [60]);
    assert.strictEqual(f.values.measure_battery, 60);
    assert.deepStrictEqual(f.events, [60, 60]);
    assert.strictEqual(f.logs.some((l) => /Battery collapse detected|Battery replacement detected/.test(l)), false);
    assert.strictEqual(f.sharedStore.battery_voltage, 2.5);
  });

  it('restores a previously corrupted zero and remembers percentage priority after restart', async () => {
    const store = {};
    const f = fixture('water_leak_sensor', store);
    f.values.measure_battery = 0;
    await f.attach();
    f.cluster.emit('attr.batteryPercentageRemaining', 60);
    await f.flushTimers();
    assert.strictEqual(f.values.measure_battery, 60);

    const next = fixture('water_leak_sensor', store);
    await next.attach();
    next.cluster.emit('attr.batteryVoltage', 25);
    await next.flushTimers();
    assert.deepStrictEqual(next.writes, []);
    assert.strictEqual(next.values.measure_battery, 60);
    next.cluster.emit('attr.batteryPercentageRemaining', 160);
    await next.flushTimers();
    assert.strictEqual(next.values.measure_battery, 80);
    next.cluster.emit('attr.batteryPercentageRemaining', 0);
    await next.flushTimers();
    assert.strictEqual(next.values.measure_battery, 0, 'a real zero percentage remains valid');
  });

  it('ignores unknown values and unrelated attributes in battery reports', async () => {
    const f = fixture();
    await f.attach();
    for (const v of [255, 65535, null, -1]) {
      f.cluster.emit('attr.batteryPercentageRemaining', v);
    }
    f.udh._handleZCLReport('powerConfiguration', { batteryVoltage: 25, batteryAlarmState: 0, batterySize: 3 }, f.cfg);
    await f.flushTimers();
    assert.deepStrictEqual(f.writes, []);
    assert.strictEqual(f.values.measure_battery, 60);
    f.udh._handleZCLReport('powerConfiguration', { batteryVoltage: 30, batteryPercentageRemaining: 200 }, f.cfg);
    await f.flushTimers();
    assert.deepStrictEqual(f.events, [100]);
  });

  it('keeps voltage as a fallback when the sensor reports no percentage', async () => {
    const f = fixture();
    f.values.measure_battery = null;
    await f.attach();
    f.cluster.emit('attr.batteryVoltage', 30);
    await f.flushTimers();
    const expected = Battery.calculateFromVoltage(3, 'CR2032', f.unified.temperature);
    assert.ok(f.writes.length > 0);
    assert.strictEqual(f.logs.some((l) => /Battery collapse detected/.test(l)), false);
    assert.ok(expected > 0);
    assert.strictEqual(f.writes[0], expected);
  });

  it('uses estimated voltage, not zero, when fusion has no previous percentage', async () => {
    const f = fixture('contact_sensor');
    f.unified._updateVoltage(3);
    await tick(); await tick();
    assert.strictEqual(f.logs.some((l) => /Battery collapse detected/.test(l)), false);
    assert.notStrictEqual(f.values.measure_battery, 0);
    assert.strictEqual(f.values.measure_battery, Battery.calculateFromVoltage(3, 'CR2032', f.unified.temperature));
  });

  it('leaves UDH conversion of other drivers unchanged', () => {
    const f = fixture('contact_sensor');
    f.udh._handleZCLAttribute('powerConfiguration', 'batteryPercentageRemaining', 60, f.cfg);
    assert.deepStrictEqual(f.events, [30]);
  });
});
