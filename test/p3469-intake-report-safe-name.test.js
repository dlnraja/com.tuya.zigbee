'use strict';
const { describe, it } = require('./_support/dual-runner');
const assert = require('assert');
const { reportSafeName } = require('../scripts/scanners/intake-triage');

// P3469: Intake triage run 46701151182 failed because an evidence report file was
// named evidence-_tz3000_cicwjqth|TS011F.json and upload-artifact rejects "|".
describe('P3469 intake triage report file names are artifact-safe', () => {
  const FORBIDDEN = /[":<>|*?\r\n/\\]/;
  it('replaces the couple separator with a double underscore', () => {
    assert.strictEqual(reportSafeName('_tz3000_cicwjqth|TS011F'), '_tz3000_cicwjqth__TS011F');
  });
  it('never keeps characters upload-artifact rejects', () => {
    for (const c of ['a|b', 'a:b', 'a"b', 'a<b>', 'a*b?', 'a\r\nb', '../x|y', 'a\\b']) {
      assert.ok(!FORBIDDEN.test(reportSafeName(c)), c);
    }
  });
  it('handles empty and long input', () => {
    assert.strictEqual(reportSafeName(null), 'unknown');
    assert.ok(reportSafeName('x'.repeat(500)).length <= 120);
  });
});
