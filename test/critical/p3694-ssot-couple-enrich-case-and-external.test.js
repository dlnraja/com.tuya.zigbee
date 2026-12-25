'use strict';
/**
 * P3694/P3696 - Guard against ssot-couple-enrich regressions:
 * 1) Case variants in driver.compose.json (e.g. 'ts0041' before 'TS0041') resolve to
 *    the canonical uppercase pid instead of overwriting 'TS0041' with 'ts0041'.
 * 2) Verified external URL sources and external curated facts keep status === 'verified'.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const _nodeTest = typeof globalThis.describe === 'function' && typeof globalThis.it === 'function'
  ? null
  : require('node:test');
const describe = _nodeTest ? _nodeTest.describe : globalThis.describe;
const it = _nodeTest ? _nodeTest.it : globalThis.it;

const ROOT = path.join(__dirname, '..', '..');
const { isStrongEvidence, preferCanonicalPid } = require(path.join(ROOT, 'tools', 'ci', 'ssot-couple-enrich.js'));

describe('P3694 ssot-couple-enrich canonical pid and external URL evidence', () => {
  it('promotes uppercase canonical pid and preserves mixed-case ids', () => {
    assert.strictEqual(preferCanonicalPid('ts0041', 'TS0041'), 'TS0041');
    assert.strictEqual(preferCanonicalPid('TS0041', 'ts0041'), 'TS0041');
    assert.strictEqual(preferCanonicalPid('Ts0041', 'TS0041'), 'TS0041');
    assert.strictEqual(preferCanonicalPid('lumi.sensor_ht', 'lumi.sensor_ht'), 'lumi.sensor_ht');
    assert.strictEqual(preferCanonicalPid('lumi.sensor_ht', 'LUMI.SENSOR_HT'), 'LUMI.SENSOR_HT');
    assert.strictEqual(preferCanonicalPid('', 'TS0041'), 'TS0041');
    assert.strictEqual(preferCanonicalPid('TS0041', ''), 'TS0041');
    assert.strictEqual(preferCanonicalPid('TS0041', 'TS0044'), 'TS0041');
  });

  it('recognizes external URL and curated external evidence as strong', () => {
    assert.strictEqual(isStrongEvidence([{ source: 'z2m', model: 'TS011F' }]), true);
    assert.strictEqual(isStrongEvidence([{ source: 'zha', file: 'x.py' }]), true);
    assert.strictEqual(isStrongEvidence([{ source: 'repo-knowledge', external: true }]), true);
    assert.strictEqual(isStrongEvidence([{ source: 'hubitat', external: true, url: 'https://github.com/kkossev/Hubitat/pull/43' }]), true);
    assert.strictEqual(isStrongEvidence([{ source: 'z2m-issue', external: true, url: 'https://github.com/Koenkk/zigbee-herdsman-converters/issues/10120' }]), true);
    assert.strictEqual(isStrongEvidence([{ source: 'curated', external: true }]), true);

    assert.strictEqual(isStrongEvidence([{ source: 'johan-app' }]), false);
    assert.strictEqual(isStrongEvidence([{ source: 'repo-knowledge', external: false }]), false);
    assert.strictEqual(isStrongEvidence([{ source: 'internal-seed', url: 'https://example.invalid/x' }]), false);
    assert.strictEqual(isStrongEvidence([{ source: 'hubitat', external: true }]), false);
    assert.strictEqual(isStrongEvidence([]), false);
    assert.strictEqual(isStrongEvidence(null), false);
  });

  it('keeps couple-sources.json verified entries backed by strong evidence', () => {
    const ssot = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'ssot', 'couple-sources.json'), 'utf8'));
    const entry = ssot.couples['_tz3000_rsqqkdxv|TS0041'];
    if (entry) {
      assert.strictEqual(entry.pid, 'TS0041');
      assert.strictEqual(entry.status, 'verified');
    } else {
      for (const c of Object.values(ssot.couples)) {
        if (c.status === 'verified') {
          assert.strictEqual(isStrongEvidence(c.sources), true, `${c.mfr}|${c.pid}`);
        }
      }
    }
  });
});
