/* eslint-env mocha */
'use strict';
// Dual-runner (P3020): run under both mocha and node:test (was bare mocha globals:
// `node --test` failed with "describe is not defined", so the file never ran in the
// node:test strict job). Behaviour and assertions unchanged.
const { describe, it } = require('./_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
describe('P3213b manifest placeholder mfr never persisted + MTG DP113/115/116 sourced', () => {
  const { ensureManufacturerSettings } = require('../lib/helpers/ManufacturerNameHelper');
  const mk = (settings, data, node) => {
    const writes = [];
    return { writes, getSetting: (k) => settings[k], getSettings: () => settings, getStoreValue: () => undefined,
      getData: () => data, node, log() {}, setSettings: async (u) => { writes.push(u); Object.assign(settings, u); },
      driver: { manifest: { zigbee: { manufacturerName: ['_TZE200_pay2byax'], productId: ['TS0203'] } } } };
  };
  it('does not write manifest[0] when the device identity is unknown (Peter c05db40d)', async () => {
    const d = mk({}, {}, {});
    await ensureManufacturerSettings(d);
    assert.ok(!d.writes.some((w) => w.zb_manufacturer_name === '_TZE200_pay2byax'));
  });
  it('heals a poisoned setting from the real interview identity', async () => {
    const d = mk({ zb_manufacturer_name: '_TZE200_pay2byax' }, { manufacturerName: '_TZ3000_26fmupbb' }, {});
    await ensureManufacturerSettings(d);
    assert.strictEqual(d.writes.pop().zb_manufacturer_name, '_TZ3000_26fmupbb');
  });
  it('keeps a real pay2byax identity', async () => {
    const d = mk({}, { manufacturerName: '_TZE200_pay2byax', productId: 'TS0601' }, {});
    await ensureManufacturerSettings(d);
    assert.strictEqual(d.writes.pop().zb_manufacturer_name, '_TZE200_pay2byax');
  });
  it('MTG DP113/115/116 guarded with Z2M semantics before the siren context map', () => {
    const src = fs.readFileSync(path.join(__dirname, '../lib/devices/UnifiedSensorBase.js'), 'utf8');
    assert.ok(src.includes('P3213-MTG') && src.includes('mtg_distance_report') && src.includes("'occupied', 'unoccupied'"));
    assert.ok(src.indexOf('P3213-MTG') < src.indexOf('const contextMapping = getContextualDpMapping'));
  });
});
describe('P3213c RawAdaptiveObserver never stringifies big values', () => {
  it('caps object/buffer/string summaries without JSON.stringify', () => {
    const { record } = require('../lib/zigbee/RawAdaptiveObserver');
    const dev = {};
    const big = {}; for (let i = 0; i < 50000; i++) {big[`k${  i}`] = i;}
    const orig = JSON.stringify; let called = 0; JSON.stringify = (...a) => { called++; return orig(...a); };
    try {
      assert.ok(String(record(dev, 'a', null, big).last).length <= 32);
      assert.ok(record(dev, 'b', null, Buffer.alloc(100000)).last.startsWith('buf:100000'));
      assert.strictEqual(record(dev, 'c', null, 'x'.repeat(1e5)).last.length, 32);
      assert.strictEqual(record(dev, 'd', null, 7).last, 7);
    } finally { JSON.stringify = orig; }
    assert.strictEqual(called, 0);
  });
});
