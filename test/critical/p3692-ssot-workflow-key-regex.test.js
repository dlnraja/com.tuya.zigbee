'use strict';
/** P3692 - Ensure SSOT Couple Enrich workflow validator regex matches ID_RE and accepts Tuya long-prefix ids (run 51579591898). */
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { ID_RE } = require('../../tools/ci/ssot-couple-enrich');

const ROOT = path.join(__dirname, '..', '..');
const WF_PATH = path.join(ROOT, '.github', 'workflows', 'ssot-couple-enrich.yml');

function extractWorkflowKeyRegex() {
  const wf = fs.readFileSync(WF_PATH, 'utf8');
  const m = wf.match(/if\(!(\/\^.+?\$\/)\.test\(k\)\)throw new Error\("bad key "/);
  assert.ok(m, 'Validate shape regex not found in .github/workflows/ssot-couple-enrich.yml');
  return new RegExp(m[1].slice(1, -1));
}

describe('P3692 SSOT workflow Validate shape key regex', () => {
  it('accepts newer Tuya long-prefix exact couples (including _tze28c1000000_rzdkn5rx|TS0601) and rejects invalid keys', () => {
    const re = extractWorkflowKeyRegex();
    const valid = [
      '_tze28c1000000_rzdkn5rx|TS0601',
      '_tze28c1000000_1co7rppm|TS0601',
      '_tze2841000000_qf5mzewi|TS0601',
      '_tze20c1000000_p3g8xiug|TS0601',
      '_tz3000_dfgbtub0|TS0042',
    ];
    for (const k of valid) {
      assert.strictEqual(re.test(k), true, 'expected workflow regex to accept ' + k);
      const mfr = k.split('|')[0];
      assert.strictEqual(ID_RE.test(mfr.toUpperCase()), true, 'expected ID_RE to accept ' + mfr);
    }
    const invalid = [
      'evil();|TS0601',
      '_t1_abcd|TS0601',
      '_tze28c1000000_rzdkn5rx|',
      '_tze28c1000000_rzdkn5rx',
      '_t' + 'a'.repeat(17) + '_abcd|TS0601',
    ];
    for (const k of invalid) {
      assert.strictEqual(re.test(k), false, 'expected workflow regex to reject ' + k);
    }
  });

  it('accepts all Tuya exact-couple keys currently in data/ssot/couple-sources.json', () => {
    const re = extractWorkflowKeyRegex();
    const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'ssot', 'couple-sources.json'), 'utf8'));
    const bad = Object.keys(doc.couples).filter((k) => k.startsWith('_t') && !re.test(k));
    assert.deepStrictEqual(bad, []);
  });
});
