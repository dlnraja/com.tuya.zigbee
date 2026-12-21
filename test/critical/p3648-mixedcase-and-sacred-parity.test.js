'use strict';

// P3648: systemic publish-compaction survival for MixedCase wire brands,
// sacred-keep parity with reported-couples.json, and non-_TZ* CI survival guard.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const {
  limitCaseForms,
  rankCaseVariant,
} = require(path.join(ROOT, 'scripts/maintenance/compact-zigbee-identifiers.cjs'));
const gate = require(path.join(ROOT, 'tools/ci/reported-couples-publish-survival.js'));

const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
const SACRED = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'config/architecture/publish-sacred-keep-couples.json'), 'utf8')
);
const REPORTED = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data/leads/reported-couples.json'), 'utf8')
).couples || [];

// Compute simulated publish payload once for the suite.
const PAYLOAD = gate.simulatePayload(ROOT, MANIFEST);

describe('P3648 MixedCase brand survival, sacred-pin parity and CI guard', () => {
  it('limitCaseForms preserves MixedCase and UPPERCASE wire brands independently of input order', () => {
    const cases = [
      { input: ['zbeacon', 'ZBEACON', 'Zbeacon'], expectKept: ['ZBEACON', 'Zbeacon'] },
      { input: ['Zbeacon', 'zbeacon', 'ZBEACON'], expectKept: ['ZBEACON', 'Zbeacon'] },
      { input: ['ewelink', 'EWELINK', 'EWeLink', 'eWeLink'], expectKept: ['EWELINK', 'eWeLink'] },
      { input: ['ewelight', 'EWELIGHT', 'Ewelight', 'eWeLight'], expectKept: ['EWELIGHT', 'eWeLight'] },
      { input: ['loratap', 'LORATAP', 'Loratap', 'LoraTap'], expectKept: ['LORATAP', 'LoraTap'] },
      { input: ['hobeian', 'Hobeian', 'HOBEIAN'], expectKept: ['HOBEIAN', 'Hobeian'] },
      { input: ['sonoff', 'Sonoff', 'SONOFF'], expectKept: ['SONOFF', 'Sonoff'] },
      { input: ['bosch', 'Bosch', 'BOSCH'], expectKept: ['BOSCH', 'Bosch'] },
      // Canonical Tuya wire form still outranks synthetic uppercase
      { input: ['_TZ3000_ABC12345', '_tz3000_abc12345', '_TZ3000_abc12345'], expectKept: ['_TZ3000_abc12345', '_tz3000_abc12345'] },
    ];
    for (const tc of cases) {
      const out = limitCaseForms(tc.input, 2, { preferMixedBrands: true });
      assert.strictEqual(out.length, 2, `expected 2 forms for ${tc.input.join(',')}, got ${out.join(',')}`);
      for (const expected of tc.expectKept) {
        assert.ok(out.includes(expected), `expected "${expected}" in [${out.join(',')}] for input [${tc.input.join(',')}]`);
      }
    }
    assert.ok(rankCaseVariant('Zbeacon', true, { preferMixedBrands: true }) < rankCaseVariant('zbeacon', true, { preferMixedBrands: true }));
    assert.ok(rankCaseVariant('eWeLink', true, { preferMixedBrands: true }) < rankCaseVariant('EWeLink', true, { preferMixedBrands: true }));
    assert.ok(rankCaseVariant('LoraTap', true, { preferMixedBrands: true }) < rankCaseVariant('Loratap', true, { preferMixedBrands: true }));
    assert.deepStrictEqual(limitCaseForms(['hobeian', 'Hobeian', 'HOBEIAN'], 2), ['HOBEIAN', 'hobeian']);
  });

  it('retains exact MixedCase wire brands in simulated publish payload across all Zbeacon and watched brand drivers', () => {
    const watchedExact = ['Zbeacon', 'eWeLink', 'LoraTap', 'eWeLight', 'Hobeian', 'Sonoff', 'Bosch'];
    const payById = new Map((PAYLOAD.drivers || []).map((d) => [d.id, d]));
    const drops = [];
    for (const d of MANIFEST.drivers || []) {
      if (!d.zigbee) {continue;}
      const srcMfrs = [].concat(d.zigbee.manufacturerName || []);
      const pd = payById.get(d.id);
      if (!pd || !pd.zigbee) {continue;}
      const payMfrs = [].concat(pd.zigbee.manufacturerName || []);
      for (const brand of watchedExact) {
        if (!srcMfrs.includes(brand)) {continue;}
        // Only check drivers where the brand key itself survived compaction (not budget-evicted whole key)
        const keySurvived = payMfrs.some((x) => x.toLowerCase() === brand.toLowerCase());
        if (keySurvived && !payMfrs.includes(brand)) {
          drops.push(`${d.id}|${brand}`);
        }
      }
    }
    assert.deepStrictEqual(drops, [], `MixedCase wire brands dropped by compaction: ${drops.join(', ')}`);
  });

  it('pins every reported-couples.json entry that exists in app.json inside publish-sacred-keep-couples.json', () => {
    const sacredSet = new Set(
      (SACRED.couples || []).map((c) => `${c.driverId}|${c.mfr}|${c.pid}`)
    );
    const unpinned = [];
    for (const c of REPORTED) {
      const src = gate.listedIn(MANIFEST, c.mfr, c.pid);
      if (!src.exact.length) {continue;}
      const pinned = src.exact.some((did) => sacredSet.has(`${did}|${c.mfr}|${c.pid}`));
      if (!pinned) {unpinned.push(`${src.exact[0]}|${c.mfr}|${c.pid}`);}
    }
    assert.deepStrictEqual(unpinned, [], `Unpinned reported couples present in app.json: ${unpinned.join(', ')}`);
  });

  it('reported-couples-publish-survival handles non-_TZ* brand interviews and reports DROPPED 0, case-suspect 0', () => {
    const parsed = gate.couplesFromIssues([
      {
        number: 844,
        title: 'Zbeacon DS01 contact sensor',
        body: '"manufacturerName": "Zbeacon", "modelId": "DS01"',
      },
      {
        number: 999,
        title: 'eWeLink SNZB-04',
        body: 'manufacturerName: eWeLink\nproductId: SNZB-04',
      },
    ]);
    assert.ok(parsed.some((c) => c.mfr === 'Zbeacon' && c.pid === 'DS01' && c.source === 'GH#844'));
    assert.ok(parsed.some((c) => c.mfr === 'eWeLink' && c.pid === 'SNZB-04' && c.source === 'GH#999'));

    const res = gate.check({ root: ROOT, manifest: MANIFEST, reported: REPORTED, payload: PAYLOAD });
    assert.strictEqual(res.dropped.length, 0, `DROPPED: ${JSON.stringify(res.dropped)}`);
    assert.strictEqual(res.suspect.length, 0, `CASE-SUSPECT: ${JSON.stringify(res.suspect)}`);

    // Verify checkAddedManufacturers detects a simulated drop and passes on surviving entries
    const dwDriver = (MANIFEST.drivers || []).find((d) => d.id === 'doorwindowsensor_4');
    const dwMfrs = (dwDriver && dwDriver.zigbee && dwDriver.zigbee.manufacturerName) || [];
    const probeMfr = dwMfrs.includes('Zbeacon') ? 'Zbeacon' : 'ZBEACON';
    const wrongCase = probeMfr === 'Zbeacon' ? 'ZBEACON' : 'zbeacon';
    const fakePay = { drivers: [{ id: 'doorwindowsensor_4', zigbee: { manufacturerName: [wrongCase], productId: ['DS01'] } }] };
    const drDrop = gate.checkAddedManufacturers({
      root: ROOT,
      manifest: MANIFEST,
      added: [{ driverId: 'doorwindowsensor_4', mfr: probeMfr }],
      payload: fakePay,
    });
    assert.strictEqual(drDrop.dropped.length, 1);
    const drOk = gate.checkAddedManufacturers({
      root: ROOT,
      manifest: MANIFEST,
      added: [{ driverId: 'doorwindowsensor_4', mfr: probeMfr }],
      payload: PAYLOAD,
    });
    assert.strictEqual(drOk.dropped.length, 0);
  });
});
