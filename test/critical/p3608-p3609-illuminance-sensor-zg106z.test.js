'use strict';
const { describe, it } = require('../_support/dual-runner');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');

describe('P3608/P3609 illuminance_sensor ZG-106Z phantom cap prune & sleepy TX guard', () => {
  it('prunes phantom climate capabilities and avoids duplicate configureReporting TX', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers/illuminance_sensor/device.js'), 'utf8');
    assert.ok(src.includes('_prunePhantomClimateCapabilities'));
    assert.ok(src.includes('measure_temperature'));
    assert.ok(src.includes('measure_humidity'));
    assert.ok(src.includes('illuminance_reporting_configured'));
    assert.ok(src.includes('this.needsPolling = false'));
    assert.ok(!src.includes('this.configureAttributeReporting(['), 'must not run duplicate boot configureAttributeReporting');
  });
});
