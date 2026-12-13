'use strict';
// P3571: the nightly ssot-couple-enrich refresh (P3136) keyed evidence by `source` only, so the fresh
// model-only 'z2m' entry overwrote the commit-pinned 'z2m' + url entry added by P3532 (bot commit d6777a7874,
// 12/12 20:02Z) and turned master red (p3532 node:test strict). Evidence identity is now source + url/ref.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const { mergeEvidence, evidenceKey } = require(path.join(ROOT, 'tools', 'ci', 'ssot-couple-enrich.js'));

const PIN = 'https://github.com/Koenkk/zigbee-herdsman-converters/blob/da28bc1efe4e2db249364b79e35a71a13d676ead/src/devices/tuya.ts#L13911';

describe('P3571 couple-sources evidence merge keeps pinned URLs', () => {
  it('a fresh model-only z2m entry does not drop a recorded z2m + url entry', () => {
    const old = [
      { source: 'z2m', model: 'TS011F_plug_2', vendor: 'Tuya' },
      { source: 'z2m-issue', url: 'https://github.com/Koenkk/zigbee2mqtt/issues/33861' },
      { source: 'z2m', url: PIN, patch: 'P3532' },
    ];
    const ev = mergeEvidence(old, [{ source: 'z2m', model: 'TS011F_plug_2', vendor: 'Tuya' }]);
    const out = [...ev.values()];
    assert.equal(out.length, 3);
    assert.ok(out.some((s) => s.url === PIN && s.patch === 'P3532'));
  });
  it('same identity: the fresh entry replaces the old one (no growth on each nightly run)', () => {
    const ev = mergeEvidence([{ source: 'zha', file: 'old.py' }], [{ source: 'zha', file: 'ts0601_x.py' }]);
    assert.deepEqual([...ev.values()], [{ source: 'zha', file: 'ts0601_x.py' }]);
    const twice = mergeEvidence([...ev.values()], [{ source: 'zha', file: 'ts0601_x.py' }]);
    assert.equal(twice.size, 1);
  });
  it('identity uses url, then ref, then empty; tolerates null input', () => {
    assert.equal(evidenceKey({ source: 'zhc', ref: 'abc' }), 'zhc|abc');
    assert.equal(evidenceKey({ source: 'z2m' }), 'z2m|');
    assert.equal(mergeEvidence(null, [null]).size, 0);
  });
  it('the P3532 couples carry their pinned zhc URL in the ledger again', () => {
    const c = require(path.join(ROOT, 'data', 'ssot', 'couple-sources.json')).couples;
    for (const k of ['_tze284_o82bxgpq|TS0601', '_tz3000_bd5rxyna|TS011F', '_tz3000_qdnrzbd3|TS0202', '_tz3210_3fokyaq6|TS0502B', '_tze204_wo2axd51|TS0601']) {
      assert.ok(c[k] && c[k].sources.some((s) => /^https:\/\/github\.com\/Koenkk\/zigbee-herdsman-converters\//.test(s.url || '')), k);
    }
  });
});
