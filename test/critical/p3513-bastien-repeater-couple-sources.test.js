'use strict';
// P3513: P3475 batch 1 put five Z2M TS0207_repeater couples on bastien zigbee_repeater; their couple-sources rows
// had a z2m source without an URL, so the autonomous-review couples gate flagged them as invented
// (bastien run 47655001895). Each row must cite the zhc tuya.ts URL and allow only zigbee_repeater.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..', '..');
const couples = JSON.parse(fs.readFileSync(path.join(root, 'data', 'ssot', 'couple-sources.json'), 'utf8')).couples;
const mfrs = ['_tz3000_kxlmv9ag', '_tz3000_r80pzsb9', '_tz3000_sgpbz53b', '_tz3000_shopg9ss', '_tz3000_wmlc9p9z'];

describe('P3513 couple-sources URL for the P3475 TS0207 repeaters', () => {
  for (const mfr of mfrs) {
    const key = mfr + '|TS0207';
    it(key + ' cites an upstream URL and allows only zigbee_repeater', () => {
      const entry = couples[key];
      assert.ok(entry, 'missing couple-sources entry');
      assert.strictEqual(entry.pid, 'TS0207');
      assert.ok(entry.sources.some((s) => s && /^https:\/\//.test(s.url || '')), 'no URL source');
      assert.deepStrictEqual(entry.drivers, ['zigbee_repeater']);
    });
  }
  it('the zigbee_repeater compose carries the five couples', () => {
    const compose = JSON.parse(fs.readFileSync(path.join(root, 'drivers', 'zigbee_repeater', 'driver.compose.json'), 'utf8'));
    const list = (compose.zigbee.manufacturerName || []).map((m) => m.toLowerCase());
    for (const mfr of mfrs) assert.ok(list.includes(mfr), mfr);
    assert.ok((compose.zigbee.productId || []).includes('TS0207'));
  });
});
