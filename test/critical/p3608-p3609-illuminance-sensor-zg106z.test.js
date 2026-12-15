'use strict';
const { describe, it } = require('../_support/dual-runner');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');

describe('P3608/P3609 illuminance_sensor ZG-106Z deep UnifiedSensorBase overrides', () => {
  it('overrides sensorCapabilities, dpMappings DP2->measure_luminance, and disables 30-min dataQuery storm', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers/illuminance_sensor/device.js'), 'utf8');
    assert.ok(src.includes('get sensorCapabilities()'));
    assert.ok(src.includes("return ['measure_luminance', 'measure_battery']"));
    assert.ok(src.includes('get dpMappings()'));
    assert.ok(src.includes("2: { capability: 'measure_luminance', divisor: 1 }"));
    assert.ok(src.includes('_startPeriodicDataQuery() {}'));
    assert.ok(src.includes('async _sendTuyaDataQuery()'));
    assert.ok(src.includes('_prunePhantomClimateCapabilities'));
    assert.ok(src.includes('illuminance_reporting_configured'));
    assert.ok(!src.includes('this.configureAttributeReporting(['));
  });
});
