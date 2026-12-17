'use strict';
// Dual-runner (P3020): run under both mocha and node:test (was bare mocha globals:
// `node --test` failed with "describe is not defined", so the file never ran in the
// node:test strict job). Behaviour and assertions unchanged.
const { describe, it } = require('./_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
describe('P3137 button_wireless_4 TS0044 skipBatteryReporting (ZHA #1746 / PR #2288)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../drivers/button_wireless_4/device.js'), 'utf8');
  it('declares additive TS0044-only skipBatteryReporting', () => {
    assert.ok(/getDeviceProfile\(\)/.test(src));
    assert.ok(/'TS0044'/.test(src));
    assert.ok(/base\.skipBatteryReporting != null\) \{return base;\}/.test(src));
  });
});
