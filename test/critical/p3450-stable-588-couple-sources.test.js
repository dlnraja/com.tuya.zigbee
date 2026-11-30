'use strict';
// P3450: the P3447 stable port placed _TZE204_zajeikkt -> led_controller_rgb and _TZE20C_ycab9txf -> siren
// (Z2M tuya.ts SP107E-Zigbee / Novato ZAS-01P); the autonomous-review couples gate needs a couple-sources row
// with an upstream URL whose allowed drivers match the compose.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..', '..');
const couples = JSON.parse(fs.readFileSync(path.join(root, 'data', 'ssot', 'couple-sources.json'), 'utf8')).couples;
const cases = [
  { key: '_tze204_zajeikkt|TS0601', mfr: '_tze204_zajeikkt', driver: 'led_controller_rgb' },
  { key: '_tze20c_ycab9txf|TS0601', mfr: '_tze20c_ycab9txf', driver: 'siren' },
];

describe('P3450 couple-sources rows for the P3447 #588 couples on stable', () => {
  for (const c of cases) {
    it(c.key + ' cites an upstream URL and allows only ' + c.driver, () => {
      const entry = couples[c.key];
      assert.ok(entry, 'missing couple-sources entry');
      assert.strictEqual(entry.pid, 'TS0601');
      assert.ok(entry.sources.some((s) => s && /^https:\/\//.test(s.url || '')), 'no URL source');
      assert.deepStrictEqual(entry.drivers, [c.driver]);
    });
    it(c.key + ' is in the ' + c.driver + ' compose', () => {
      const compose = JSON.parse(fs.readFileSync(path.join(root, 'drivers', c.driver, 'driver.compose.json'), 'utf8'));
      const mfrs = (compose.zigbee.manufacturerName || []).map((m) => m.toLowerCase());
      assert.ok(mfrs.includes(c.mfr));
      assert.ok((compose.zigbee.productId || []).includes('TS0601'));
    });
  }
});
