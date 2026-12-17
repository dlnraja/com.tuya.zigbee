'use strict';
// P3256: a code-identical tip (bot [skip ci] commits) must not hold master as "superseded" forever.
// Dual-runner (P3020): run under both mocha and node:test (was bare mocha globals:
// `node --test` failed with "describe is not defined", so the file never ran in the
// node:test strict job). Behaviour and assertions unchanged.
const { describe, it } = require('./_support/dual-runner');
const assert = require('assert');
const { missingCiAction } = require('../.github/scripts/athom-publish-policy.js');

describe('P3256 CI gate adopts a code-identical tip', () => {
  it('adopts the tip when it is code-identical to the gated SHA', () => {
    assert.strictEqual(missingCiAction({ state: 'missing', sha: 'a', tip: 'b', tipCodeIdentical: true }), 'adopt-tip');
  });
  it('still holds as superseded when the tip changed code or is unknown', () => {
    assert.strictEqual(missingCiAction({ state: 'missing', sha: 'a', tip: 'b', tipCodeIdentical: false }), 'superseded');
    assert.strictEqual(missingCiAction({ state: 'missing', sha: 'a', tip: 'b' }), 'superseded');
  });
  it('keeps the old answers for tip == sha and non-missing states', () => {
    assert.strictEqual(missingCiAction({ state: 'missing', sha: 'a', tip: 'a' }), 'dispatch');
    assert.strictEqual(missingCiAction({ state: 'green', sha: 'a', tip: 'b', tipCodeIdentical: true }), 'wait');
  });
});
