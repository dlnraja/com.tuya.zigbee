'use strict';
// P3702: Regression guard against per-lookup heap churn in DeviceFingerprintDB.
// Root cause: lib/DeviceFingerprintDB.lookup() scanned Object.entries(FINGERPRINT_DB)
// with normalize() on every miss and rebuilt a fresh candidates object in _heuristicLookup(),
// defeating FingerprintMatcher's WeakMap cache (~915KB/call -> ~44MB over 48 lookups under
// high-heap Mocha runs). lib/tuya/DeviceFingerprintDB._ensureShardForManufacturer() also
// rebuilt _lowercaseIndex twice under heap pressure.

const { describe, it } = require('../_support/dual-runner');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const compoundDb = require('../../lib/DeviceFingerprintDB');
const tuyaDb = require('../../lib/tuya/DeviceFingerprintDB');

describe('P3702 DeviceFingerprintDB lookup heap churn guard', () => {
  it('lookupExact matches exact and case-insensitive keys and skips heuristic/default fallbacks', () => {
    const exact = compoundDb.lookupExact('_TZE200_aqnazj70', 'TS0601');
    assert.ok(exact && exact.driver === 'switch_4gang' && exact.matchType === 'exact');

    const ci = compoundDb.lookupExact('_TzE200_AqNaZj70', 'ts0601');
    assert.ok(ci && ci.driver === 'switch_4gang' && ci.matchType === 'exact_ci');

    // Unknown mfr with known productId must return null for lookupExact,
    // while full lookup() still returns the productId_default fallback.
    const missExact = compoundDb.lookupExact('_TZ3000_unknown_p3702', 'TS0601');
    assert.equal(missExact, null);
    const fullFallback = compoundDb.lookup('_TZ3000_unknown_p3702', 'TS0601');
    assert.ok(fullFallback && fullFallback.matchType === 'productId_default');
  });

  it('lookup works when destructured from the module exports', () => {
    const { lookup } = compoundDb;
    const result = lookup('_TZE200_aqnazj70', 'TS0601');
    assert.ok(result && result.driver === 'switch_4gang' && result.matchType === 'exact');
    const ci = lookup('_TzE200_AqNaZj70', 'ts0601');
    assert.ok(ci && ci.driver === 'switch_4gang' && ci.matchType === 'exact_ci');
  });

  it('48 real shard lookups stay well below the 25MB heap ceiling even under >50MB live heap', function () {
    // P3707: under full-suite --expose-gc heap pressure, 48 shard loads trigger >100 synchronous BootBudget.maybeGc() sweeps (>10s on CI).
    if (this && typeof this.timeout === 'function') {this.timeout(60000);}
    const dir = tuyaDb.FP_SHARDS_DIR;
    const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json') && name !== 'manifest.json');
    const couples = [];
    for (const name of files) {
      if (couples.length >= 48) {break;}
      if (files.indexOf(name) % 4 !== 0) {continue;}
      const data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      const mfr = Object.keys(data)[0];
      if (!mfr) {continue;}
      const pid = (data[mfr].modelIds && data[mfr].modelIds[0]) || '';
      couples.push([mfr, pid]);
    }
    assert.ok(couples.length >= 40);

    // Keep live heap above the 40MB pressure threshold so eviction + compound miss paths exercise.
    const ballast = [];
    while (process.memoryUsage().heapUsed < 55 * 1024 * 1024) {
      ballast.push(new Array(200000).fill(1));
    }

    const prev = process.env.PARSE_TRACE;
    process.env.PARSE_TRACE = '0';
    const before = process.memoryUsage().heapUsed;
    try {
      for (const [mfr, pid] of couples) {
        tuyaDb.getFingerprint(mfr, pid);
        compoundDb.lookup(mfr, pid || 'TS0601');
      }
      const house = tuyaDb.getFingerprint('_TZ3000_axpdxqgu', 'TS0041');
      assert.equal(typeof (house && house.driverId), 'string');
      assert.ok(house.driverId.length > 0);
    } finally {
      if (prev === undefined) {delete process.env.PARSE_TRACE;} else {process.env.PARSE_TRACE = prev;}
    }

    const grew = process.memoryUsage().heapUsed - before;
    assert.ok(ballast.length >= 0);
    assert.ok(grew < 25 * 1024 * 1024, `P3702 heap grew ${grew} bytes under pressure`);
  });
});
