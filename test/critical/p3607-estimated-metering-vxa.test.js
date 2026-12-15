'use strict';
const { describe, it } = require('../_support/dual-runner');
const assert = require('node:assert/strict');
const { computeCalculatedPower, parseEstCfg, install } = require('../../lib/metering/EstimatedMeteringFleet');

describe('P3607 EstimatedMeteringFleet W = V x A fallback & est_cfg', () => {
  it('computes W = V x A (with optional powerFactor and limits) cleanly', () => {
    assert.equal(computeCalculatedPower(230, 0.5), 115);
    assert.equal(computeCalculatedPower(230, 0.5, 0.8), 92);
    assert.equal(computeCalculatedPower(230, 0.01), null);
    assert.equal(computeCalculatedPower(40, 1), null);
    assert.equal(computeCalculatedPower(320, 1), null);
    assert.equal(computeCalculatedPower(230, 20), null);
    assert.equal(computeCalculatedPower(230, 0.01, 1, { imin: 0.005 }), 2.3);
  });

  it('parses est_cfg compact key=value settings safely', () => {
    assert.deepEqual(parseEstCfg('on=40,idle=2,imin=0.05,pf=0.9,est=1,calc=1,bogus=99'), {
      on: 40, idle: 2, imin: 0.05, pf: 0.9, est: 1, calc: 1
    });
    assert.deepEqual(parseEstCfg(''), {});
  });

  it('prefers calculated V x A over static class load and respects est_cfg on/calc=0', async () => {
    const written = {};
    const caps = { onoff: true, measure_power: 0, measure_voltage: 230, measure_current: 0.5 };
    let estCfg = '';
    const dev = {
      driver: { manifest: { id: 'plug_energy_monitor', class: 'socket' } },
      getCapabilities: () => Object.keys(caps),
      hasCapability: (c) => c in caps,
      getCapabilityValue: (c) => caps[c],
      getSetting: (k) => (k === 'est_cfg' ? estCfg : undefined),
      getStoreValue: () => undefined,
      setStoreValue: async () => {},
      safeSetCapabilityValue: async (c, v) => { written[c] = v; },
      setCapabilityValue: async (c, v) => { written[c] = v; },
      log: () => {},
    };
    const m = install(dev, { noTimer: true });
    assert.ok(m);
    await m.applyEstimate('test');
    assert.equal(written.measure_power, 115);

    estCfg = 'on=55,calc=0';
    await m.applyEstimate('test-no-calc');
    assert.equal(written.measure_power, 55);
  });
});
