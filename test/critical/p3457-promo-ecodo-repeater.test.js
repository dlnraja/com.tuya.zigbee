'use strict';
/** P3457 - ECODO ECD-ZB-REPEATER (_TZ3210_cmnwaylf|TS0501B) promoted universal_zigbee -> bulb_dimmable (zhc tuya.ts L5890, tuyaLight). */
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const rj = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
describe('P3457 ECD-ZB-REPEATER promotion', () => {
  it('lives on bulb_dimmable (both cases, TS0501B) and no longer on universal_zigbee', () => {
    const b = rj('drivers/bulb_dimmable/driver.compose.json').zigbee;
    assert.ok(b.manufacturerName.includes('_TZ3210_cmnwaylf') && b.manufacturerName.includes('_tz3210_cmnwaylf'));
    assert.ok(b.productId.includes('TS0501B'));
    const u = rj('drivers/universal_zigbee/driver.compose.json').zigbee;
    assert.ok(!u.manufacturerName.some((m) => m.toLowerCase() === '_tz3210_cmnwaylf'));
  });
  it('is pinned and recorded as promoted', () => {
    assert.ok(rj('config/architecture/publish-sacred-keep-couples.json').couples.some((e) => e.mfr === '_TZ3210_cmnwaylf' && e.pid === 'TS0501B' && e.driverId === 'bulb_dimmable'));
    const e = rj('data/leads/provisional-couples.json').entries.find((x) => x.mfr === '_TZ3210_cmnwaylf');
    assert.strictEqual(e.status, 'promoted');
    assert.strictEqual(e.driver, 'bulb_dimmable');
  });
  it('the two Vareo/Appartme couples stay provisional (no per-couple DP profile yet)', () => {
    const es = rj('data/leads/provisional-couples.json').entries;
    for (const m of ['_TZE284_48ye65rk', '_TZE284_fziifcxj']) assert.strictEqual(es.find((x) => x.mfr === m).status, 'provisional');
  });
});
