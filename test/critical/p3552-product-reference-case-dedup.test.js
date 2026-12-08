'use strict';
// P3552 (GH#682): product-reference.json listed every manufacturer once per case
// form (16,811 keys for 4,334 real manufacturers; _tze204_f91miyhj alone had 4
// byte-identical keys). tools/ci/build-product-reference.js now emits one
// canonical key per manufacturer (wire-string form `_PREFIX_suffix`, routing
// data unioned across the forms). Negative control: on the old file this test
// fails with 12,477 lowercase collisions.
// Out of scope (deliberate, not duplicates): driver.compose.json case forms —
// pairing must match whatever case the device reports, and the publish pipeline
// keeps up to 2 case forms (maxCaseForms=2). data/ssot/couple-sources.json has
// no case collisions.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

describe('P3552 GH#682 product-reference has one canonical key per manufacturer', () => {
  const db = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'product-reference.json'), 'utf8'));
  const ref = db.reference;

  it('no two keys share a lowercase form', () => {
    const seen = new Map();
    const collisions = [];
    for (const k of Object.keys(ref)) {
      const lc = k.toLowerCase();
      if (seen.has(lc)) {collisions.push(`${seen.get(lc)} vs ${k}`);}
      else {seen.set(lc, k);}
    }
    assert.deepStrictEqual(collisions, []);
  });

  it('count is the number of unique manufacturers (no case-form inflation)', () => {
    assert.ok(db.count > 4000, `count=${db.count}`);
    assert.strictEqual(db.count, Object.keys(ref).length);
    assert.ok(db.count < 6000, `count=${db.count} (case forms must not inflate it)`);
  });

  it('the GH#682 example _tze204_f91miyhj exists exactly once, with unioned routing', () => {
    const keys = Object.keys(ref).filter((k) => k.toLowerCase() === '_tze204_f91miyhj');
    assert.deepStrictEqual(keys, ['_TZE204_f91miyhj']);
    const e = ref._TZE204_f91miyhj;
    assert.strictEqual(e.driverId, 'plug_energy_monitor');
    assert.ok((e.modelIds || []).includes('01MINIZB'), 'unioned modelIds keep 01MINIZB');
    assert.ok((e.modelIds || []).length > 10, `modelIds=${(e.modelIds || []).length}`);
  });

  it('known lookups still resolve (wire-string keys)', () => {
    const h = ref._TZE284_hodyryli;
    assert.ok(h, '_TZE284_hodyryli present');
    assert.ok(h.driverId === 'climate_sensor' || h.driverId === 'climate_sensor_zt08');
    assert.ok((h.batteries || []).length > 0, 'battery types present');
  });

  it('every reference driverId exists', () => {
    const missing = new Set();
    for (const [mfr, e] of Object.entries(ref)) {
      if (e.driverId && !fs.existsSync(path.join(ROOT, 'drivers', e.driverId, 'driver.compose.json'))) {
        missing.add(`${mfr}->${e.driverId}`);
      }
    }
    assert.deepStrictEqual([...missing], []);
  });
});
