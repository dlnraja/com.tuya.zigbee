'use strict';
const { describe, it } = require('../_support/dual-runner');
const assert = require('node:assert/strict');
const { computeCalculatedPower, FleetEstimatedMetering } = require('../../lib/metering/EstimatedMeteringFleet');

describe('P3607 EstimatedMeteringFleet W = V x A fallback', () => {
  it('computes W = V x A (with optional powerFactor) within valid range', () => {
    assert.equal(computeCalculatedPower(230, 0.5), 115);
    assert.equal(computeCalculatedPower(230, 0.5, 0.8), 92);
    assert.equal(computeCalculatedPower(230, 0.01), null);
    assert.equal(computeCalculatedPower(40, 1), null);
    assert.equal(computeCalculatedPower(320, 1), null);
    assert.equal(computeCalculatedPower(230, 20), null);
  });

  it('prefers calculated V x A over static class load in FleetEstimatedMetering when V and A exist', async () => {
    const written = {};
    const caps = { onoff: true, measure_power: 0, measure_voltage: 230, measure_current: 0.5 };
    const dev = {
      driver: { manifest: { id: 'plug_energy_monitor', class: 'socket' } },
      getCapabilities: () => Object.keys(caps),
      hasCapability: (c) => c in caps,
      getCapabilityValue: (c) => caps[c],
      getSetting: () => undefined,
      getStoreValue: () => undefined,
      setStoreValue: async () => {},
      safeSetCapabilityValue: async (c, v) => { written[c] = v; },
      setCapabilityValue: async (c, v) => { written[c] = v; },
      log: () => {},
    };
    const m = new FleetEstimatedMetering(dev);
    await m.applyEstimate('test');
    assert.equal(written.measure_power, 115);
  });
});
