'use strict';
// WHY(P3647 / GH#844 prpoth): Zbeacon (capital Z) + DS01 door/window contact sensor
// (EP1 [0,3,1,1280,32], out [25], IAS Zone contactSwitch) paired as Unknown on Test
// v9.0.1720/v9.0.1724 because master lacked a sacred-keep pin so scripts/prepare-publish.js
// compaction dropped Zbeacon while keeping zbeacon/ZBEACON, and stable-v5/bastien-home
// lacked Zbeacon in doorwindowsensor_4.
// Cross-checked: ZHA zhaquirks/zbeacon/doorsensor.py, deCONZ #7415, pvvx DS01_zbeacon.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const gate = require(path.join(ROOT, 'tools/ci/reported-couples-publish-survival.js'));

describe('P3647 Zbeacon DS01 survives publish compaction (GH#844)', function () {
  this.timeout(120000);

  it('is declared on doorwindowsensor_4 in driver.compose.json and app.json', () => {
    const compose = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'drivers/doorwindowsensor_4/driver.compose.json'), 'utf8'),
    );
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const drv = manifest.drivers.find((d) => d.id === 'doorwindowsensor_4');
    assert.ok(drv, 'doorwindowsensor_4 must exist in app.json');
    assert.ok(compose.zigbee.manufacturerName.includes('Zbeacon'), 'compose must include Zbeacon');
    assert.ok(compose.zigbee.productId.includes('DS01'), 'compose must include DS01');
    assert.ok(drv.zigbee.manufacturerName.includes('Zbeacon'), 'app.json must include Zbeacon');
    assert.ok(drv.zigbee.productId.includes('DS01'), 'app.json must include DS01');
  });

  it('is pinned in publish-sacred-keep-couples.json and reported-couples.json', () => {
    const pins = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'config/architecture/publish-sacred-keep-couples.json'), 'utf8'),
    ).couples;
    const reported = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'data/leads/reported-couples.json'), 'utf8'),
    ).couples;
    assert.ok(
      pins.some((c) => c.mfr === 'Zbeacon' && c.pid === 'DS01' && c.driverId === 'doorwindowsensor_4'),
      'Zbeacon|DS01 must be pinned on doorwindowsensor_4 in publish-sacred-keep-couples.json',
    );
    assert.ok(
      reported.some((c) => c.mfr === 'Zbeacon' && c.pid === 'DS01'),
      'Zbeacon|DS01 must be in data/leads/reported-couples.json',
    );
  });

  it('survives simulated publish compaction via reported-couples-publish-survival gate', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const r = gate.check({
      root: ROOT,
      manifest,
      reported: [{ mfr: 'Zbeacon', pid: 'DS01', source: 'GH#844' }],
    });
    assert.deepStrictEqual(r.dropped, [], 'Zbeacon|DS01 must not be dropped by publish compaction');
    assert.deepStrictEqual(r.suspect, [], 'Zbeacon|DS01 must match exact case in published payload');
  });
});
