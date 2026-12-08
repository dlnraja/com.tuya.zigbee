'use strict';
// P3542: reported couples must survive the REAL publish pipeline, not just the
// P3200 simulation. The simulation replays compaction + TS0601 top-up in memory;
// it cannot see drops introduced by the P3201 sourced pass or the P3229
// split-back. prepare-publish.js therefore runs the same gate on the real
// compacted payload (before the hold step, so held drivers cannot
// false-positive) and fails the publish on any dropped reported couple.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const gate = require(path.join(root, 'tools/ci/reported-couples-publish-survival.js'));

describe('P3542 reported couples survive the real publish payload', function () {
  this.timeout(120000);
  it('prepare-publish wires the reported-couples gate on the real payload', () => {
    const src = fs.readFileSync(path.join(root, 'scripts', 'prepare-publish.js'), 'utf8');
    assert.ok(src.includes("require('../tools/ci/reported-couples-publish-survival.js')"), 'gate module required');
    assert.ok(src.includes('FATAL(P3542)'), 'dropped couples fail the publish');
    assert.ok(src.includes('HOMEY_P3200_PUBLISH_GATE'), 'escape hatch documented');
    assert.ok(src.includes('p3541SourceManifest'), 'pre-compaction source manifest kept for the gate');
    // The gate must run BEFORE the hold step (held drivers are still present,
    // so a held driver cannot false-positive as a dropped couple).
    const gateAt = src.indexOf('P3542: reported couples must survive the REAL publish pipeline');
    const holdAt = src.indexOf('5a2) Publish hold');
    assert.ok(gateAt > 0 && holdAt > 0 && gateAt < holdAt, 'gate runs before the hold step');
  });
  it('flags a reported couple dropped by a sourced-pass-style dedupe', () => {
    const manifest = { drivers: [{ id: 'd', zigbee: { manufacturerName: ['_TZ3000_aaaaaaaa', '_TZ3000_bbbbbbbb'], productId: ['TS0201'] } }] };
    // Sourced pass deduped the exact-case form away, keeping only the other maker.
    const payload = { drivers: [{ id: 'd', zigbee: { manufacturerName: ['_TZ3000_aaaaaaaa'], productId: ['TS0201'] } }] };
    const r = gate.check({ manifest, payload, reported: [{ mfr: '_TZ3000_bbbbbbbb', pid: 'TS0201', source: 'GH#x' }] });
    assert.strictEqual(r.dropped.length, 1);
    assert.strictEqual(r.dropped[0].mfr, '_TZ3000_bbbbbbbb');
  });
  it('no reported couple is dropped from the current simulated payload', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
    const reported = JSON.parse(fs.readFileSync(path.join(root, 'data/leads/reported-couples.json'), 'utf8')).couples;
    const r = gate.check({ root, manifest, reported });
    assert.deepStrictEqual(r.dropped, []);
  });
});
