'use strict';
/**
 * P3694 - Guard against ssot-couple-enrich nightly regressions (commit cb04797b40):
 * 1) Case variants in driver.compose.json (e.g. 'ts0041' before 'TS0041') must resolve to
 *    the canonical uppercase pid instead of overwriting 'TS0041' with 'ts0041'.
 * 2) Verified external URL sources (hubitat, z2m-issue, smartthings, battery-notes, etc.)
 *    and external curated facts must keep status === 'verified'.
 */
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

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

  it('keeps _tz3000_rsqqkdxv|TS0041 verified with canonical uppercase pid in couple-sources.json', () => {
    const ssot = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'ssot', 'couple-sources.json'), 'utf8'));
    const entry = ssot.couples['_tz3000_rsqqkdxv|TS0041'];
    assert.ok(entry, 'missing _tz3000_rsqqkdxv|TS0041');
    assert.strictEqual(entry.pid, 'TS0041');
    assert.strictEqual(entry.status, 'verified');
    assert.strictEqual(entry.reason, undefined);
    assert.ok(entry.sources.length >= 4, 'expected all 4 recorded external URL sources');
  });
  it('preserves verified status for external zigbee2mqtt evidence stored in refs', () => {
    const ssot = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'ssot', 'couple-sources.json'), 'utf8'));
    const entry = ssot.couples['_tze200_khzbklyh|TS0601'];
    assert.ok(entry, 'missing _tze200_khzbklyh|TS0601');
    const url = 'https://github.com/Koenkk/zigbee-herdsman-converters/blob/master/src/devices/hobeian.ts';
    assert.strictEqual(isStrongEvidence([{ source: 'zigbee2mqtt', external: true, refs: [url] }]), true);
    assert.strictEqual(isStrongEvidence([{ source: 'zigbee2mqtt', external: true, url }]), true);
    assert.strictEqual(isStrongEvidence([{ source: 'zigbee2mqtt', external: false, refs: [url] }]), false);
    assert.strictEqual(isStrongEvidence([{ source: 'zigbee2mqtt', external: true, refs: ['registry'] }]), false);
    assert.strictEqual(isStrongEvidence([{ source: 'zigbee2mqtt', external: true, refs: url }]), false);
    assert.strictEqual(isStrongEvidence([{ source: 'repo-knowledge', external: false, refs: [url] }]), false);
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    if (app.id === 'com.dlnraja.tuya.zigbee') {
      assert.strictEqual(isStrongEvidence(entry.sources), true);
      assert.strictEqual(entry.status, 'verified');
    }
  });

});
