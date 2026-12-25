'use strict';
/**
 * P3691 lot 2026-12-25:
 *  1. Moes ZM-104B-M _TZ3000_qaa59zqd / TS0002 (zhc TS0002_basic + SmartThings Edge
 *     two switches) owned by switch_2gang only, moved out of button_wireless_2.
 *  2. Soil DP15 % timestamp persisted, so DP14 enum after a restart cannot
 *     overwrite the true battery percentage (GH#850).
 *  3. Unreachable plug energy poll backs off exponentially, bounded (diag a721bd7b).
 */
require('../_support/homey-stub');
const { describe, it, before, after } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const MFR = '_tz3000_qaa59zqd';
const hasMfr = (z) => (z.manufacturerName || []).some((x) => String(x).toLowerCase() === MFR);
const pids = (z) => [...new Set((z.productId || []).map((x) => String(x).toUpperCase()))];

describe('P3691 Moes ZM-104B-M couple', () => {
  it('switch_2gang is the single TS0002 owner in compose and app.json, with two gangs', () => {
    const composeOwners = [];
    for (const d of fs.readdirSync(path.join(ROOT, 'drivers'))) {
      const p = path.join('drivers', d, 'driver.compose.json');
      if (!fs.existsSync(path.join(ROOT, p))) { continue; }
      const z = readJson(p).zigbee;
      if (z && hasMfr(z) && pids(z).includes('TS0002')) { composeOwners.push(d); }
    }
    assert.deepStrictEqual(composeOwners, ['switch_2gang']);
    const app = readJson('app.json');
    const appOwners = app.drivers.filter((d) => d.zigbee && hasMfr(d.zigbee) && pids(d.zigbee).includes('TS0002')).map((d) => d.id);
    assert.deepStrictEqual(appOwners, ['switch_2gang']);
    const sw = readJson('drivers/switch_2gang/driver.compose.json');
    assert.ok(sw.capabilities.includes('onoff') && sw.capabilities.includes('onoff.gang2'), 'two gangs');
    assert.ok(sw.zigbee.manufacturerName.includes('_TZ3000_qaa59zqd'), 'exact wire form');
    assert.ok(!hasMfr(readJson('drivers/button_wireless_2/driver.compose.json').zigbee), 'moved out of button driver');
    const sacred = readJson('config/architecture/publish-sacred-keep-couples.json').couples;
    assert.ok(sacred.some((c) => c.mfr === '_TZ3000_qaa59zqd' && c.pid === 'TS0002' && c.driverId === 'switch_2gang'), 'sacred-keep pin');
    const reported = readJson('data/leads/reported-couples.json').couples;
    assert.ok(reported.some((c) => c.mfr === '_TZ3000_qaa59zqd' && c.pid === 'TS0002'), 'reported-couples entry');
  });
});

function fakeSoil(store) {
  const Dev = require('../../drivers/soil_sensor/device');
  const d = Object.create(Dev.prototype);
  const caps = {};
  d.log = () => {}; d.error = () => {};
  d.getSetting = (k) => k === 'zb_manufacturer_name' ? '_TZE204_myd45weu' : undefined;
  d.getStoreValue = (k) => store[k];
  d.setStoreValue = async (k, v) => { store[k] = v; };
  d.hasCapability = () => true;
  d.safeSetCapabilityValue = async (c, v) => { caps[c] = v; };
  d._triggerMoistureFlows = () => {}; d._triggerTemperatureFlows = () => {}; d._triggerECFlows = () => {};
  return { d, caps };
}

describe('P3691 soil lastDp15At persistence (GH#850)', () => {
  it('DP15=70 persists, restart, DP14=1 ignored, battery stays 70', async () => {
    const store = {};
    const Parent = Object.getPrototypeOf(Object.getPrototypeOf(fakeSoil(store).d));
    const orig = Parent._handleDP;
    const reached = [];
    Parent._handleDP = function (dp, v) {
      reached.push([Number(dp), v]);
      if (Number(dp) === 15) { this.safeSetCapabilityValue('measure_battery', v); }
      if (Number(dp) === 14) { this.safeSetCapabilityValue('measure_battery', v * 50); }
    };
    try {
      const first = fakeSoil(store);
      first.d._handleDP(15, 70);
      await new Promise((r) => setImmediate(r));
      assert.strictEqual(first.caps.measure_battery, 70);
      assert.ok(store.p3021c_soil_guard.lastDp15At > 0, 'lastDp15At persisted on valid DP15');
      // Simulated restart: fresh device instance, same store.
      const second = fakeSoil(store);
      second.caps.measure_battery = 70;
      second.d._handleDP(14, 1);
      await new Promise((r) => setImmediate(r));
      assert.strictEqual(second.caps.measure_battery, 70, 'DP14 enum did not overwrite after restart');
      assert.deepStrictEqual(reached.map((r) => r[0]), [15], 'DP14 stopped by guard after restart');
    } finally {
      Parent._handleDP = orig;
    }
  });
});

describe('P3691 unreachable plug energy-poll backoff', () => {
  const P = require('../../lib/devices/UnifiedPlugBase');
  const base = Object.getPrototypeOf(P.prototype);
  const hadOwn = Object.prototype.hasOwnProperty.call(base, 'safeSetCapabilityValue');
  const orig = base.safeSetCapabilityValue;
  before(() => { base.safeSetCapabilityValue = async function () { return true; }; });
  after(() => { if (hadOwn) { base.safeSetCapabilityValue = orig; } else { delete base.safeSetCapabilityValue; } });

  it('failed polls skip ticks with growing delay, success resets', async () => {
    let reads = 0;
    let fail = true;
    const elec = {
      async readAttributes() {
        reads++;
        if (fail) { throw new Error('unreachable'); }
        return { activePower: 5, rmsVoltage: 230, rmsCurrent: 20 };
      },
    };
    const dev = Object.create(P.prototype);
    const timers = [];
    Object.assign(dev, {
      zclNode: { endpoints: { 1: { clusters: { electricalMeasurement: elec } } } },
      homey: { setInterval: (fn) => { timers.push(fn); return 2; }, setTimeout: () => 1, clearInterval() {}, clearTimeout() {} },
      hasCapability: () => true,
      log: () => {}, error: () => {},
    });
    Object.defineProperty(dev, 'zclEnergyDivisors', { value: { power: 1, voltage: 1, current: 1000, energy: 100 } });
    dev._startEnergyPoll(dev.zclNode);
    const tick = timers[0];
    await tick();
    assert.strictEqual(reads, 1);
    assert.strictEqual(dev._energyPollFailures, 1);
    const firstDelay = dev._energyPollNextAt - Date.now();
    assert.ok(firstDelay > 3 * 60 * 1000 && firstDelay <= 4 * 60 * 1000, `first backoff ~4 min, got ${firstDelay}`);
    await tick();
    assert.strictEqual(reads, 1, 'tick inside backoff window does not poll');
    dev._energyPollNextAt = 0; // window elapsed
    await tick();
    assert.strictEqual(reads, 2);
    assert.strictEqual(dev._energyPollFailures, 2);
    const secondDelay = dev._energyPollNextAt - Date.now();
    assert.ok(secondDelay > firstDelay, 'backoff grows exponentially');
    dev._energyPollNextAt = 0;
    fail = false;
    await tick();
    assert.strictEqual(dev._energyPollFailures, 0, 'success resets backoff');
    assert.strictEqual(dev._energyPollNextAt, 0);
  });
});
