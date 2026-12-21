'use strict';

// P3653: verify P3609 default limitCaseForms UPPER+lower brand contract and
// P3648 publish-compaction preferMixedBrands parity coexist without regression.
const { describe, it } = require('../_support/dual-runner');
const assert = require('node:assert/strict');
const path = require('path');

const {
  limitCaseForms,
  rankCaseVariant,
} = require(path.join(__dirname, '..', '..', 'scripts', 'maintenance', 'compact-zigbee-identifiers.cjs'));

describe('P3653 limitCaseForms P3609 default + P3648 preferMixedBrands parity', () => {
  it('default limitCaseForms keeps P2671/P3609 UPPER+lower brand priority deterministically', () => {
    assert.deepEqual(limitCaseForms(['hobeian', 'Hobeian', 'HOBEIAN'], 2), ['HOBEIAN', 'hobeian']);
    assert.deepEqual(limitCaseForms(['HOBEIAN', 'hobeian', 'Hobeian'], 2), ['HOBEIAN', 'hobeian']);
    assert.ok(rankCaseVariant('HOBEIAN', true) < rankCaseVariant('hobeian', true));
    assert.ok(rankCaseVariant('hobeian', true) < rankCaseVariant('Hobeian', true));
  });

  it('preferMixedBrands option preserves UPPER+MixedCase wire brands deterministically for publish compaction', () => {
    assert.deepEqual(
      limitCaseForms(['zbeacon', 'ZBEACON', 'Zbeacon'], 2, { preferMixedBrands: true }),
      ['ZBEACON', 'Zbeacon']
    );
    assert.deepEqual(
      limitCaseForms(['hobeian', 'Hobeian', 'HOBEIAN'], 2, { preferMixedBrands: true }),
      ['HOBEIAN', 'Hobeian']
    );
    assert.deepEqual(
      limitCaseForms(['ewelink', 'EWELINK', 'EWeLink', 'eWeLink'], 2, { preferMixedBrands: true }),
      ['EWELINK', 'eWeLink']
    );
  });
});
