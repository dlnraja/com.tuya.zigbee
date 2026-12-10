'use strict';

/**
 * P3560 — Bastien intelligent upstream fallback sourcer (bastien-home <- master / stable-v5)
 * Verifies identity shield, diagnostic extraction, intelligent candidate scoring,
 * runtime diagnostic tag formatting, SSOT wiring, and workflow hygiene.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const sourcer = require('../../tools/ci/bastien-source-from-upstream.js');
const resolver = require('../../lib/zigbee/BastienUpstreamResolver.js');

describe('P3560 Bastien intelligent upstream sourcer', () => {
  it('enforces hard identity shield (never overwrites Bastien identity files)', () => {
    for (const forbidden of ['app.json', '.homeycompose/app.json', 'package.json', 'config/architecture/bastien-house-ssot.json']) {
      assert.strictEqual(sourcer.isSafeSourcePath(forbidden), false, `must block ${forbidden}`);
    }
    assert.strictEqual(sourcer.isSafeSourcePath('.github/workflows/bastien-publish.yml'), false);
    assert.strictEqual(sourcer.isSafeSourcePath('../outside.js'), false);
    assert.strictEqual(sourcer.isSafeSourcePath('drivers/zigbee_repeater/device.js'), true);
    assert.strictEqual(sourcer.isSafeSourcePath('lib/tuya/SomeHelper.js'), true);
  });

  it('extracts couples from runtime tags, Homey diagnostics JSON, and mfr|pid strings', () => {
    const sample = [
      '[BASTIEN-UPSTREAM-SOURCE] mfr=HOBEIAN pid=ZG-204Z current=universal_fallback prefer=master,stable-v5',
      'User Message: "modelId": "TS0601", "manufacturerName": "_TZE284_aao3yzhs"',
      'Also seen: _TZ3000_kt7obmnn|TS0042',
    ].join('\n');
    const extracted = sourcer.extractCouplesFromText(sample);
    assert.strictEqual(extracted.length, 3);
    assert.deepStrictEqual(extracted[0], { mfr: 'HOBEIAN', pid: 'ZG-204Z' });
    assert.deepStrictEqual(extracted[1], { mfr: '_TZE284_aao3yzhs', pid: 'TS0601' });
    assert.deepStrictEqual(extracted[2], { mfr: '_TZ3000_kt7obmnn', pid: 'TS0042' });
  });

  it('ranks candidates intelligently (pinned + kept fleet + specific + both branches > generic)', () => {
    const keepSet = new Set(['presence_sensor_radar', 'switch_1gang']);
    const generic = sourcer.scoreCandidate(
      { driver: 'universal_fallback', sourceBranch: 'master', matchKind: 'ci', pinnedInUpstream: false, sacredInUpstream: false, presentInBoth: false },
      { keepSet, preferredRef: 'master' },
    );
    const specificInFleet = sourcer.scoreCandidate(
      { driver: 'presence_sensor_radar', sourceBranch: 'master', matchKind: 'exact', pinnedInUpstream: true, sacredInUpstream: true, presentInBoth: true },
      { keepSet, preferredRef: 'master' },
    );
    const stablePreferred = sourcer.scoreCandidate(
      { driver: 'presence_sensor_radar', sourceBranch: 'stable-v5', matchKind: 'exact', pinnedInUpstream: false, sacredInUpstream: false, presentInBoth: true },
      { keepSet, preferredRef: 'stable-v5' },
    );
    const masterNonPreferred = sourcer.scoreCandidate(
      { driver: 'presence_sensor_radar', sourceBranch: 'master', matchKind: 'exact', pinnedInUpstream: false, sacredInUpstream: false, presentInBoth: true },
      { keepSet, preferredRef: 'stable-v5' },
    );
    assert.ok(specificInFleet.score > generic.score);
    assert.ok(stablePreferred.score > masterNonPreferred.score);
  });

  it('local coverage detects already-covered Bastien house couple', () => {
    const local = sourcer.checkLocalCoverage(ROOT, { couple: { mfr: 'HOBEIAN', pid: 'ZG-204Z' } });
    assert.strictEqual(local.driverExists, true);
    assert.strictEqual(local.inKeepFleet, true);
    assert.strictEqual(local.couplePinned, true);
  });

  it('runtime BastienUpstreamResolver emits parseable tag for Bastien app only', () => {
    assert.strictEqual(resolver.isBastienApp('com.dlnraja.tuya.zigbee.bastien'), true);
    assert.strictEqual(resolver.isBastienApp('com.dlnraja.tuya.zigbee'), false);
    const line = resolver.formatUpstreamSourceRequest({ mfr: '_TZE204_vw5ufrvc', pid: 'TS0601', currentDriver: 'universal_fallback' });
    assert.ok(line.includes('[BASTIEN-UPSTREAM-SOURCE]'));
    const roundTrip = sourcer.extractCouplesFromText(line);
    assert.deepStrictEqual(roundTrip, [{ mfr: '_TZE204_vw5ufrvc', pid: 'TS0601' }]);
  });

  it('workflow and SSOT are properly wired and P2606-compliant', () => {
    const yml = fs.readFileSync(path.join(ROOT, '.github/workflows/bastien-source-upstream.yml'), 'utf8');
    assert.ok(yml.includes('shell: bash'));
    assert.ok(yml.includes('com.dlnraja.tuya.zigbee.bastien'));
    assert.ok(!/pull_request_target/.test(yml));
    assert.ok(yml.includes('# >>> about (P3069)'));

    const ssot = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/architecture/bastien-house-ssot.json'), 'utf8'));
    assert.strictEqual(ssot.enrichment.direction, 'bastien_to_public_only');
    assert.ok(ssot.upstreamFallbackSource);
    assert.deepStrictEqual(ssot.upstreamFallbackSource.sources, ['master', 'stable-v5']);
    assert.strictEqual(ssot.upstreamFallbackSource.cadence, 'weekly_max_once');
    assert.strictEqual(ssot.upstreamFallbackSource.cooldownHours, 168);
    assert.strictEqual(ssot.upstreamFallbackSource.requireMasterAvailable, true);
    assert.ok(yml.includes("cron: '35 4 * * 0'"), 'must run at most once per week (Sunday)');
    assert.ok(yml.includes('168'), 'must enforce 168h weekly cooldown');
    assert.ok(yml.includes('master_unavailable'), 'must gate on master availability');
  });
});