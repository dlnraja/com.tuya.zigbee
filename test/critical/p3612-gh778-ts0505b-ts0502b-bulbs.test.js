'use strict';
const { describe, it } = require('../_support/dual-runner');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');

describe('P3612 GH#778 TS0505B / TS0502B bulbs', () => {
  it('lists _TZ3210_gbyhz34u, _TZ3210_xnhyqaot in bulb_rgbw and _TZ3210_6lan5i2r in bulb_tunable_white', () => {
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const cases = [
      ['bulb_rgbw', '_TZ3210_gbyhz34u'],
      ['bulb_rgbw', '_TZ3210_xnhyqaot'],
      ['bulb_tunable_white', '_TZ3210_6lan5i2r'],
    ];
    for (const [drvId, mfr] of cases) {
      const compose = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', drvId, 'driver.compose.json'), 'utf8'));
      assert.ok(compose.zigbee.manufacturerName.includes(mfr), drvId + ' compose missing ' + mfr);
      const appDrv = app.drivers.find((d) => d.id === drvId);
      assert.ok(appDrv && appDrv.zigbee.manufacturerName.includes(mfr), drvId + ' app.json missing ' + mfr);
    }
  });
});
