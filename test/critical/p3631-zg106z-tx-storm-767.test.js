'use strict';
// WHY(P3631 / #767, diag b9e94a0f, _TZ3000_7y90pany ZG-106Z v9.0.1713):
// illuminance P3620 confirmed in the field (raw 3011 -> 2 lux in the log),
// but TX error hit 64% after ~12 h and battery raced 90/85/73%. Root cause
// in code, not radio: batteryPercentageRemaining is unsupported on this
// couple, reporting config failed, the hourly polling fallback ran the
// P3017 read chain, every ZCL step was unsupported, and magic-query forced
// queryAllDatapoints({force:true}); requestAllDPs then cascaded
// dataQuery/command/getData/requestDP(1)/mcuVersionRequest frames at a
// sleeping end device. Tuya TS0222-class sensors report battery themselves
// (DP4, 4 h heartbeat) - a periodic read must never force TX at sleepy
// battery devices, and a timeout must abort the cascade.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

const MC = require('../../lib/zigbee/MethodChain');

const UNSUP = () => Object.assign(new Error('UNSUPPORTED_ATTRIBUTE'), { status: 0x86 });

function mkDev(extra = {}) {
  const store = {};
  return Object.assign({
    zclNode: { endpoints: { 1: { clusters: { powerConfiguration: { readAttributes: async () => { throw UNSUP(); } }, tuya: {} } } } },
    getStoreValue: (k) => store[k],
    setStoreValue: async (k, v) => { store[k] = v; },
    log: () => {},
  }, extra);
}

describe('P3631 ZG-106Z TX storm: no forced magic-query at sleepy battery devices (#767)', () => {
  it('battery sleepy device: magic-query never sends queryAllDatapoints', async () => {
    let q = 0;
    const d = mkDev({
      hasCapability: (c) => c === 'measure_battery',
      mainsPowered: false,
      tuyaEF00Manager: { queryAllDatapoints: async () => { q++; return true; } },
    });
    const steps = MC.standardReadSteps(d, {
      cluster: d.zclNode.endpoints[1].clusters.powerConfiguration,
      clusterLabel: 'powerConfiguration', attribute: 'batteryPercentageRemaining', endpoint: 1,
    });
    assert.deepStrictEqual(steps.map((x) => x.name), ['zcl-native', 'alt-endpoint', 'magic-query']);
    const r = await MC.runChain(d, 'read.powerConfiguration.batteryPercentageRemaining', steps, { now: 0 });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.via, null);
    assert.strictEqual(q, 0);
  });

  it('mains-powered device with measure_battery: magic-query still available', async () => {
    let q = 0;
    const d = mkDev({
      hasCapability: (c) => c === 'measure_battery',
      mainsPowered: true,
      tuyaEF00Manager: { queryAllDatapoints: async (o) => { q++; assert.deepStrictEqual(o, { force: true }); return true; } },
    });
    const steps = MC.standardReadSteps(d, {
      cluster: d.zclNode.endpoints[1].clusters.powerConfiguration,
      clusterLabel: 'powerConfiguration', attribute: 'batteryPercentageRemaining', endpoint: 1,
    });
    const r = await MC.runChain(d, 'read.powerConfiguration.batteryPercentageRemaining', steps, { now: 0 });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.via, 'magic-query');
    assert.strictEqual(q, 1);
  });

  it('forceActiveTuyaMode battery device: magic-query still available', async () => {
    let q = 0;
    const d = mkDev({
      hasCapability: (c) => c === 'measure_battery',
      mainsPowered: false,
      forceActiveTuyaMode: true,
      tuyaEF00Manager: { queryAllDatapoints: async () => { q++; return true; } },
    });
    const steps = MC.standardReadSteps(d, {
      cluster: d.zclNode.endpoints[1].clusters.powerConfiguration,
      clusterLabel: 'powerConfiguration', attribute: 'batteryPercentageRemaining', endpoint: 1,
    });
    const r = await MC.runChain(d, 'read.powerConfiguration.batteryPercentageRemaining', steps, { now: 0 });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.via, 'magic-query');
    assert.strictEqual(q, 1);
  });

  it('magic:false removes the magic-query step entirely', async () => {
    let q = 0;
    const d = mkDev({
      hasCapability: (c) => c === 'measure_battery',
      mainsPowered: true,
      tuyaEF00Manager: { queryAllDatapoints: async () => { q++; return true; } },
    });
    const steps = MC.standardReadSteps(d, {
      cluster: d.zclNode.endpoints[1].clusters.powerConfiguration,
      clusterLabel: 'powerConfiguration', attribute: 'batteryPercentageRemaining', endpoint: 1,
      magic: false,
    });
    assert.deepStrictEqual(steps.map((x) => x.name), ['zcl-native', 'alt-endpoint']);
    const r = await MC.runChain(d, 'read.powerConfiguration.batteryPercentageRemaining', steps, { now: 0 });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(q, 0);
  });

});
