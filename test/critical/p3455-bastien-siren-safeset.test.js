'use strict';
// P3455: bastien siren volume tile must go through safeSetCapabilityValue
// (same TITAN raw-set rule as master/stable; Syntax Check on those branches
// already requires it, and master 151 uses safeSetCapabilityValue).
const assert = require('assert');
const { describe, it } = require('../_support/dual-runner');
const fs = require('fs');
const path = require('path');

describe('P3455 bastien siren volume uses safeSetCapabilityValue', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'drivers', 'siren', 'device.js'), 'utf8');

  it('sendAlarmVolume writes volume_set via safeSetCapabilityValue, not raw setCapabilityValue', () => {
    const start = src.indexOf('async sendAlarmVolume');
    const end = src.indexOf('async safeSetCapabilityValue', start);
    assert.ok(start >= 0 && end > start, 'sendAlarmVolume block');
    const block = src.slice(start, end);
    assert.match(block, /this\.safeSetCapabilityValue\('volume_set'/);
    assert.doesNotMatch(block, /this\.setCapabilityValue\s*\(/);
  });
});
