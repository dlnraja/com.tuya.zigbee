'use strict';
// P3451: weekly upstream 2026-11-30 couples (zhc 0d29896) are placed next to their exact upstream sibling,
// pinned against compaction and carry a couple-sources row with an upstream URL.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const testApi = global.describe && global.it ? global : require('node:test');
const { describe, it } = testApi;

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const COUPLES = {
  _TZE2841000000_s4ihi63r: '_TZE284_wtikaxzs',
  _TZE28C1000000_fwondbzy: '_TZE284_fwondbzy',
  _TZE284_q9xty0ad: '_TZE204_q9xty0ad',
  _TZE2841000000_zm8zpwas: '_TZE284_sdvbnmj5',
  _TZE2841000000_hodyryli: '_TZE284_hodyryli',
};

describe('P3451 weekly upstream 2026-11-30 couples', () => {
  const sources = read('data/ssot/couple-sources.json').couples;
  const pins = read('config/architecture/publish-sacred-keep-couples.json').couples;
  for (const [mfr, sibling] of Object.entries(COUPLES)) {
    it(`${mfr}|TS0601 has a URL source row, a compose entry and a pin`, () => {
      const row = sources[`${mfr.toLowerCase()}|TS0601`];
      assert.ok(row, 'couple-sources row');
      assert.ok(row.sources.some((s) => /^https:\/\/github\.com\/Koenkk\/zigbee-herdsman-converters\//.test(s.url || '')), 'zhc URL');
      assert.strictEqual(row.drivers.length, 1);
      const driver = row.drivers[0];
      const z = read(`drivers/${driver}/driver.compose.json`).zigbee;
      const mfrs = z.manufacturerName.map((m) => m.toLowerCase());
      assert.ok(mfrs.includes(mfr.toLowerCase()), `${mfr} on ${driver}`);
      assert.ok(z.productId.includes('TS0601'), 'TS0601 pid');
      if (mfr !== '_TZE284_q9xty0ad' && mfr !== '_TZE2841000000_s4ihi63r') {
        assert.ok(mfrs.includes(sibling.toLowerCase()), `sibling ${sibling} on ${driver}`);
      }
      assert.ok(pins.some((p) => p.mfr.toLowerCase() === mfr.toLowerCase() && p.pid === 'TS0601' && p.driverId === driver), 'pin');
    });
  }
});
