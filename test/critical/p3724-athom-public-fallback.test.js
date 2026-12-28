'use strict';
// P3724: Public Athom API fallback for assert-athom-final and master-publish-breaker
// when the private /build endpoint returns an empty list despite a valid PAT.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { describe, it } = require('../_support/dual-runner');
const { fetchPublicBuilds, mergeBuilds } = require('../../.github/scripts/athom-public-status');
const finalGate = require('../../.github/scripts/assert-athom-final');

const BREAKER_PATH = path.join(__dirname, '../../.github/scripts/master-publish-breaker.js');

function okFetch(body) {
  return async () => ({ ok: true, status: 200, json: async () => body });
}

describe('P3724 Athom public API fallback', () => {
  it('fetchPublicBuilds parses testBuild and liveBuild and returns [] on HTTP error or throw', async () => {
    const parsed = await fetchPublicBuilds('com.dlnraja.tuya.zigbee.bastien', {
      fetchImpl: okFetch({
        testBuild: { id: 363, version: '1.0.356', stateChangedAt: '2026-12-28T22:00:00.000Z' },
        liveBuild: { id: 350, version: '1.0.340', stateChangedAt: '2026-12-01T10:00:00.000Z' },
      }),
    });
    assert.deepStrictEqual(parsed, [
      { id: 363, version: '1.0.356', state: 'test', channel: 'test', at: '2026-12-28T22:00:00.000Z', source: 'public-api' },
      { id: 350, version: '1.0.340', state: 'live', channel: 'live', at: '2026-12-01T10:00:00.000Z', source: 'public-api' },
    ]);

    const httpErr = await fetchPublicBuilds('com.dlnraja.tuya.zigbee', {
      fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    });
    assert.deepStrictEqual(httpErr, []);

    const thrown = await fetchPublicBuilds('com.dlnraja.tuya.zigbee', {
      fetchImpl: async () => { throw new Error('network down'); },
    });
    assert.deepStrictEqual(thrown, []);
  });

  it('mergeBuilds preserves private failure states and deduplicates matching version+state', () => {
    const priv = [
      { id: 100, version: '1.0.356', state: 'processing_failed' },
      { id: 99, version: '1.0.355', state: 'test' },
    ];
    const pub = [
      { id: 99, version: '1.0.355', state: 'test', source: 'public-api' },
      { id: 101, version: '1.0.356', state: 'test', source: 'public-api' },
    ];
    const merged = mergeBuilds(priv, pub);
    assert.strictEqual(merged.length, 3);
    assert.strictEqual(merged[0].state, 'processing_failed');
    assert.strictEqual(merged[1].id, 99);
    assert.strictEqual(merged[2].id, 101);
  });

  it('assert-athom-final evaluateWithPublic confirms live Test via public API without false greens', async () => {
    const confirmed = await finalGate.evaluateWithPublic({
      appId: 'com.dlnraja.tuya.zigbee.bastien',
      version: '1.0.356',
      privateBuilds: [],
      fetchImpl: okFetch({ testBuild: { id: 363, version: '1.0.356' } }),
    });
    assert.strictEqual(confirmed.v.done, true);
    assert.strictEqual(confirmed.v.ok, true);
    assert.strictEqual(confirmed.v.viaPublic, true);
    assert.match(confirmed.v.reason, /public API/);

    const mismatch = await finalGate.evaluateWithPublic({
      appId: 'com.dlnraja.tuya.zigbee.bastien',
      version: '1.0.356',
      privateBuilds: [],
      fetchImpl: okFetch({ testBuild: { id: 362, version: '1.0.355' } }),
    });
    assert.strictEqual(mismatch.v.done, false);
    assert.strictEqual(mismatch.v.ok, false);

    const failedPriv = await finalGate.evaluateWithPublic({
      appId: 'com.dlnraja.tuya.zigbee.bastien',
      version: '1.0.356',
      privateBuilds: [{ id: 363, version: '1.0.356', state: 'processing_failed' }],
      fetchImpl: okFetch({ testBuild: { id: 363, version: '1.0.356' } }),
    });
    assert.strictEqual(failedPriv.v.done, true);
    assert.strictEqual(failedPriv.v.ok, false);
  });

  if (fs.existsSync(BREAKER_PATH)) {
    it('master-publish-breaker resolvePublicFallback only kicks in for valid PAT with healthy public build', () => {
      const breaker = require(BREAKER_PATH);
      const healthyPub = [{ id: 3843, version: '9.0.1769', state: 'test', source: 'public-api' }];

      const ok = breaker.resolvePublicFallback({
        snap: { pat: 'valid', builds: [] },
        publicBuilds: healthyPub,
      });
      assert.strictEqual(ok.used, true);
      assert.strictEqual(ok.builds.length, 1);
      assert.strictEqual(breaker.decide({ builds: ok.builds, event: 'push', snapshotOk: true }).skip, false);

      const badPat = breaker.resolvePublicFallback({
        snap: { pat: 'invalid', builds: [] },
        publicBuilds: healthyPub,
      });
      assert.strictEqual(badPat.used, false);

      const emptyPub = breaker.resolvePublicFallback({
        snap: { pat: 'valid', builds: [] },
        publicBuilds: [],
      });
      assert.strictEqual(emptyPub.used, false);

      const pf = (id) => ({ id, version: `9.0.${id}`, state: 'processing_failed', stateMeta: 'AggregateError: x' });
      const hasPriv = breaker.resolvePublicFallback({
        snap: { pat: 'valid', builds: [pf(3), pf(2), pf(1)] },
        publicBuilds: healthyPub,
      });
      assert.strictEqual(hasPriv.used, false);
      assert.strictEqual(breaker.decide({ builds: hasPriv.builds, event: 'push', snapshotOk: true }).skip, true);
    });
  }
});
