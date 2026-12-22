'use strict';
// P3665: on case-insensitive filesystems (Windows/macOS), require('./util') or require('../../lib/util')
// resolves to lib/Util.js instead of lib/util/index.js. Keep all 6 production call sites explicit.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const utilIndex = require(path.join(ROOT, 'lib', 'util', 'index.js'));

const TARGETS = [
  'lib/TuyaZigBeeLightDevice.js',
  'lib/devices/BaseUnifiedDevice.js',
  'lib/tuya/TuyaZigbeeDevice.js',
  'drivers/curtain_module/device.js',
  'drivers/curtain_module_2_gang/device.js',
  'drivers/dimmer_1_gang/device.js',
];

describe('P3665 explicit lib/util/index imports (cross-platform safety)', () => {
  it('lib/util/index.js exports all required Zigbee helper functions', () => {
    for (const name of [
      'mapValueRange',
      'limitValue',
      'calculateLevelControlTransitionTime',
      'calculateColorControlTransitionTime',
      'wrapAsyncWithRetry',
      'wait',
      'assertZCLNode',
      'assertClusterSpecification',
    ]) {
      assert.strictEqual(typeof utilIndex[name], 'function', `lib/util/index.js must export function ${name}`);
    }
  });

  it('all production callers use explicit util/index rather than ambiguous util', () => {
    const ambiguous = /require\(\s*['"](?:\.\.?\/)+lib\/util['"]\s*\)|require\(\s*['"]\.\.?\/util['"]\s*\)/;
    for (const rel of TARGETS) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.ok(!ambiguous.test(src), `${rel} must not use ambiguous util require`);
      assert.ok(/util\/index['"]/.test(src), `${rel} must explicitly require util/index`);
    }
  });
});
