'use strict';

// Dual-runner (P3020): run under both mocha and node:test (was bare mocha globals:
// `node --test` failed with "describe is not defined", so the file never ran in the
// node:test strict job). Behaviour and assertions unchanged.
const { describe, it } = require('./_support/dual-runner');
const assert = require('assert');
const {
  comboCount,
  compactZigbeeIdentifiers,
} = require('../scripts/maintenance/compact-zigbee-identifiers.cjs');

function range(prefix, count) {
  return Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`);
}

describe('Publish Zigbee identifier compaction', function() {
  it('caps broad manufacturer/product matrices per driver', function() {
    const manifest = {
      drivers: [
        {
          id: 'broad_driver',
          zigbee: {
            manufacturerName: range('M', 12),
            productId: range('P', 5),
          },
        },
        {
          id: 'small_driver',
          zigbee: {
            manufacturerName: ['Known', 'Known', ''],
            productId: ['Model'],
          },
        },
        {
          id: 'synthetic_driver',
          zigbee: {
            manufacturerName: [
              '_hybrid_synthetic_driver_needs_device_assignment',
              '_GENERIC_SYNTHETIC_DRIVER',
            ],
            productId: ['TS0601'],
          },
        },
        {
          id: 'mixed_driver',
          zigbee: {
            manufacturerName: ['_GENERIC_MIXED_DRIVER', 'RealMfr'],
            productId: ['TS0601'],
          },
        },
      ],
    };

    const result = compactZigbeeIdentifiers(manifest, {
      maxDriverCombos: 20,
      maxTotalCombos: 100,
    });

    assert.strictEqual(result.beforeTotal, 65);
    assert.strictEqual(result.afterTotal, 22);
    assert.strictEqual(result.changed, 1);
    assert.strictEqual(result.pruned, 1);
    assert.strictEqual(result.filteredSyntheticManufacturers, 3);
    assert.strictEqual(comboCount(manifest.drivers[0]), 20);
    assert.deepStrictEqual(manifest.drivers[0].zigbee.productId, range('P', 5));
    assert.strictEqual(manifest.drivers[0].zigbee.manufacturerName.length, 4);
    assert.strictEqual(manifest.drivers.some(driver => driver.id === 'synthetic_driver'), false);
    assert.deepStrictEqual(
      manifest.drivers.find(driver => driver.id === 'mixed_driver').zigbee.manufacturerName,
      ['RealMfr'],
    );
    assert.strictEqual(result.overTotalLimit, false);
  });

  it('pass 2 trims total publish combinations into budget', function() {
    const manifest = {
      drivers: [
        {
          id: 'first',
          zigbee: {
            manufacturerName: range('A', 12),
            productId: range('P', 5),
          },
        },
        {
          id: 'second',
          zigbee: {
            manufacturerName: range('B', 12),
            productId: range('P', 5),
          },
        },
      ],
    };

    const result = compactZigbeeIdentifiers(manifest, {
      maxDriverCombos: 20,
      maxTotalCombos: 30,
    });

    // WHY(103a3575d9 pass2 combo fix / P2252): a second pass now trims to the TOTAL budget too
    // (RAW afterTotal ≤ maxTotal), so this manifest is no longer reported over budget.
    assert.ok(result.afterTotal <= 30, `afterTotal ${result.afterTotal}`);
    assert.strictEqual(result.changed, 2);
    assert.strictEqual(result.overTotalLimit, false);
  });
});
