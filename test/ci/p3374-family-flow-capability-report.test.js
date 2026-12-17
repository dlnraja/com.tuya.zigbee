'use strict';
/* eslint-env mocha */
// Dual-runner (P3020): run under both mocha and node:test (was bare mocha globals:
// `node --test` failed with "describe is not defined", so the file never ran in the
// node:test strict job). Behaviour and assertions unchanged.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const { main } = require('../../scripts/ci/family-flow-capability-report');

describe('P3374 family flow/capability report (report only)', () => {
  it('runs and does not remove anything', () => {
    const report = main();
    assert.ok(report.families.length >= 1);
    assert.strictEqual(typeof report.divergenceCount, 'number');
    assert.match(report.note, /Report only/);
  });
});
