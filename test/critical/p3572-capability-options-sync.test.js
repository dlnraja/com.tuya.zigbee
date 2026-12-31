'use strict';

const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const O = require('../../lib/flow/CapabilityOptionCards');
const S = require('../../lib/intelligence/CapabilityOptionsSync');
const Ux = require('../../lib/utils/HomeyCapabilityUx');
const cap = 'measure_power';

function makeDevice() {
  const d = {
    opts: { decimals: 3, units: { en: 'W' }, title: 'Power' },
    store: {}, rules: new Map(), writes: 0,
    hasCapability: (c) => c === cap,
    getCapabilities: () => [cap],
    getCapabilityValue: () => 12,
    getCapabilityOptions() { return { ...this.opts }; },
    async setCapabilityOptions(c, o) {
      await new Promise((r) => setImmediate(r));
      this.writes++;
      this.opts = { ...o };
    },
    getStoreValue(k) { return this.store[k]; },
    async setStoreValue(k, v) { this.store[k] = JSON.parse(JSON.stringify(v)); },
  };
  d._iotInference = { rules: () => d.rules };
  d.setRule = (r) => { d.rules = r ? new Map([[1, { capability: cap, ...r }]]) : new Map(); return S.syncCapabilityOptions(d, d.rules); };
  return d;
}

describe('P3572 Flow options and P3578 display rules', () => {
  for (const first of ['flow', 'rule']) {
    for (const removeFirst of ['flow', 'rule']) {
      it(`${first} set first, ${removeFirst} removed first`, async () => {
        const d = makeDevice();
        const rule = { decimals: 1, units: 'kW', min: 0, max: 100 };
        if (first === 'flow') {
          await O.applyOption(d, cap, 'decimals', '0');
          await O.applyOption(d, cap, 'units', 'VA');
          await d.setRule(rule);
        } else {
          await d.setRule(rule);
          await O.applyOption(d, cap, 'decimals', '0');
          await O.applyOption(d, cap, 'units', 'VA');
        }
        assert.strictEqual(d.opts.decimals, 0);
        assert.deepStrictEqual(d.opts.units, { en: 'VA' });
        assert.strictEqual(d.opts.min, 0);
        assert.strictEqual(d.opts.max, 100);
        const writes = d.writes;
        for (let i = 0; i < 2; i++) {
          await O.reapplyOptions(d);
          await S.syncCapabilityOptions(d, d.rules);
        }
        assert.strictEqual(d.writes, writes, 'stable choices do not rewrite options');
        if (removeFirst === 'flow') {
          await O.applyOption(d, cap, 'decimals', '');
          await O.applyOption(d, cap, 'units', '');
          assert.strictEqual(d.opts.decimals, 1);
          assert.strictEqual(d.opts.units, 'kW');
          await d.setRule(null);
        } else {
          await d.setRule(null);
          assert.strictEqual(d.opts.decimals, 0);
          assert.deepStrictEqual(d.opts.units, { en: 'VA' });
          await O.applyOption(d, cap, 'decimals', '');
          await O.applyOption(d, cap, 'units', '');
        }
        assert.deepStrictEqual(d.opts, { decimals: 3, units: { en: 'W' }, title: 'Power' });
        assert.deepStrictEqual(d.store[O.STORE_KEY], {});
      });
    }
  }

  it('serialises concurrent startup, first Flow action and rule changes', async () => {
    const d = makeDevice();
    const start = d.setRule({ min: 0, decimals: 1 });
    const flow = O.applyOption(d, cap, 'decimals', 2);
    await Promise.all([start, flow]);
    await Promise.all([
      O.applyOption(d, cap, 'units', 'VA'),
      O.applyOption(d, cap, 'tag', 'off'),
      d.setRule({ min: 1, max: 50, decimals: 1 }),
      O.reapplyOptions(d),
    ]);
    assert.strictEqual(d.opts.decimals, 2);
    assert.deepStrictEqual(d.opts.units, { en: 'VA' });
    assert.strictEqual(d.opts.preventTag, true);
    assert.strictEqual(d.opts.min, 1);
    assert.strictEqual(d.opts.max, 50);
    await assert.rejects(O.applyOption(d, cap, 'decimals', 9));
    await O.applyOption(d, cap, 'decimals', 4);
    assert.strictEqual(d.opts.decimals, 4);
    await d.setRule(null);
    await O.applyOption(d, cap, 'decimals', '');
    await O.applyOption(d, cap, 'units', '');
    assert.strictEqual(d.opts.decimals, 3);
    assert.deepStrictEqual(d.opts.units, { en: 'W' });
  });

  it('restores originally absent options after both controls are removed', async () => {
    const d = makeDevice();
    d.opts = { title: 'Power' };
    await d.setRule({ decimals: 1 });
    await O.applyOption(d, cap, 'decimals', 0);
    await d.setRule(null);
    await O.applyOption(d, cap, 'decimals', '');
    assert.deepStrictEqual(d.opts, { title: 'Power' });
  });

  it('preserves Flow choices during delayed unit recycling', async () => {
    const d = makeDevice();
    await O.applyOption(d, cap, 'units', 'kW');
    await O.applyOption(d, cap, 'insights', 'off');
    d.removeCapability = async () => { d.opts = {}; };
    d.addCapability = async () => {};
    d.setCapabilityValue = async () => {};
    let writes = 0;
    const set = d.setCapabilityOptions.bind(d);
    let done;
    const finished = new Promise((r) => { done = r; });
    d.setCapabilityOptions = async (c, o) => { await set(c, o); writes++; done(); };
    d.store.p3362_units_insights_recycle_needed = true;
    d.homey = { settings: { get: () => undefined }, setTimeout: (fn) => setImmediate(fn) };
    Ux.scheduleUnitsRecycle(d, [cap]);
    await finished;
    assert.strictEqual(writes, 1);
    assert.deepStrictEqual(d.opts.units, { en: 'kW' });
    assert.strictEqual(d.opts.preventInsights, true);
  });
});
