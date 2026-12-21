'use strict';
// P3664 (GH#848, @Mikeverlaan): WOOX R7047 Smart Door/Window Sensor (_TZ3000_sok8bqck / TS0203)
// paired as a generic on/off switch instead of contact_sensor.
// Keep exact wire case _TZ3000_sok8bqck|TS0203 declared, pinned, and surviving publish compaction.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const gate = require(path.join(ROOT, 'tools/ci/reported-couples-publish-survival.js'));

describe('P3664 WOOX R7047 _TZ3000_sok8bqck TS0203 survives publish compaction (GH#848)', function () {
  this.timeout(120000);

  it('is declared on contact_sensor in driver.compose.json and app.json', () => {
    const compose = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'drivers/contact_sensor/driver.compose.json'), 'utf8'),
    );
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const drv = manifest.drivers.find((d) => d.id === 'contact_sensor');
    assert.ok(drv, 'contact_sensor must exist in app.json');
    assert.ok(compose.zigbee.manufacturerName.includes('_TZ3000_sok8bqck'), 'compose must include _TZ3000_sok8bqck');
    assert.ok(compose.zigbee.productId.includes('TS0203'), 'compose must include TS0203');
    assert.ok(drv.zigbee.manufacturerName.includes('_TZ3000_sok8bqck'), 'app.json must include _TZ3000_sok8bqck');
    assert.ok(drv.zigbee.productId.includes('TS0203'), 'app.json must include TS0203');
  });

  it('is pinned in publish-sacred-keep-couples.json and reported-couples.json', () => {
    const pins = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'config/architecture/publish-sacred-keep-couples.json'), 'utf8'),
    ).couples;
    const reported = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'data/leads/reported-couples.json'), 'utf8'),
    ).couples;
    assert.ok(
      pins.some((c) => c.mfr === '_TZ3000_sok8bqck' && c.pid === 'TS0203' && c.driverId === 'contact_sensor'),
      '_TZ3000_sok8bqck|TS0203 must be pinned on contact_sensor in publish-sacred-keep-couples.json',
    );
    assert.ok(
      reported.some((c) => c.mfr === '_TZ3000_sok8bqck' && c.pid === 'TS0203'),
      '_TZ3000_sok8bqck|TS0203 must be in data/leads/reported-couples.json',
    );
  });

  it('survives simulated publish compaction via reported-couples-publish-survival gate', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const r = gate.check({
      root: ROOT,
      manifest,
      reported: [{ mfr: '_TZ3000_sok8bqck', pid: 'TS0203', source: 'GH#848' }],
    });
    assert.deepStrictEqual(r.dropped, [], '_TZ3000_sok8bqck|TS0203 must not be dropped by publish compaction');
    assert.deepStrictEqual(r.suspect, [], '_TZ3000_sok8bqck|TS0203 must match exact case in published payload');
  });
});
