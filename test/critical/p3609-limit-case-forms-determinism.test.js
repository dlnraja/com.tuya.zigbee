'use strict';
const { describe, it } = require('../_support/dual-runner');
const assert = require('node:assert/strict');
const { limitCaseForms } = require('../../scripts/maintenance/compact-zigbee-identifiers.cjs');

describe('P3609 / #682 order-independent canonical limitCaseForms', () => {
  it('preserves canonical Tuya wire form regardless of alphabetical or uppercase-first ordering', () => {
    const a = ['_TZ3210_f8dqbuze', '_tz3210_f8dqbuze', '_TZ3210_F8DQBUZE'];
    const b = ['_TZ3210_F8DQBUZE', '_TZ3210_f8dqbuze', '_tz3210_f8dqbuze'];
    const c = ['_tz3210_f8dqbuze', '_TZ3210_F8DQBUZE', '_TZ3210_f8dqbuze'];
    assert.deepEqual(limitCaseForms(a, 2), ['_TZ3210_f8dqbuze', '_tz3210_f8dqbuze']);
    assert.deepEqual(limitCaseForms(b, 2), ['_TZ3210_f8dqbuze', '_tz3210_f8dqbuze']);
    assert.deepEqual(limitCaseForms(c, 2), ['_TZ3210_f8dqbuze', '_tz3210_f8dqbuze']);
  });

  it('keeps P2671 uppercase+lowercase brand priority deterministically', () => {
    assert.deepEqual(limitCaseForms(['hobeian', 'Hobeian', 'HOBEIAN'], 2), ['HOBEIAN', 'hobeian']);
    assert.deepEqual(limitCaseForms(['HOBEIAN', 'hobeian', 'Hobeian'], 2), ['HOBEIAN', 'hobeian']);
  });
});
