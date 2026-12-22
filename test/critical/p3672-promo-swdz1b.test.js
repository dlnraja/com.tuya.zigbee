'use strict';
/** P3672 - Nova Digital SWDZ-1-B (_TZE28C1000000_1co7rppm|TS0601) promoted to switch_dimmer_1gang (zhc tuya.ts#L8687 fd62d6d); ZG-205Z/A metadata synced to presence_sensor_radar_zg205za (P3547). */
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const rj = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

describe('P3672 SWDZ-1-B promotion and ZG-205Z/A ledger sync', () => {
  it('places _TZE28C1000000_1co7rppm|TS0601 on switch_dimmer_1gang (compose + app.json)', () => {
    const c = rj('drivers/switch_dimmer_1gang/driver.compose.json').zigbee;
    assert.ok(c.manufacturerName.includes('_TZE28C1000000_1co7rppm'));
    assert.ok(c.manufacturerName.includes('_tze28c1000000_1co7rppm'));
    assert.ok(c.productId.includes('TS0601'));
    const a = rj('app.json').drivers.find((d) => d.id === 'switch_dimmer_1gang').zigbee;
    assert.ok(a.manufacturerName.includes('_TZE28C1000000_1co7rppm'));
    assert.ok(a.manufacturerName.includes('_tze28c1000000_1co7rppm'));
  });

  it('pins _TZE28C1000000_1co7rppm|TS0601 in publish-sacred-keep-couples.json and records promoted status', () => {
    const sk = rj('config/architecture/publish-sacred-keep-couples.json').couples;
    assert.ok(sk.some((e) => e.mfr === '_TZE28C1000000_1co7rppm' && e.pid === 'TS0601' && e.driverId === 'switch_dimmer_1gang'));
    const prov = rj('data/leads/provisional-couples.json').entries;
    const sw = prov.find((e) => e.mfr === '_TZE28C1000000_1co7rppm');
    assert.strictEqual(sw.status, 'promoted');
    assert.strictEqual(sw.driver, 'switch_dimmer_1gang');
  });

  it('records already-placed ZG-205Z/A couples as promoted on presence_sensor_radar_zg205za', () => {
    const prov = rj('data/leads/provisional-couples.json').entries;
    for (const mfr of ['_TZD200_sjq0qok6', '_TZD200_1a9lu9iy']) {
      const e = prov.find((x) => x.mfr === mfr && x.pid === 'TS0225');
      assert.strictEqual(e.status, 'promoted');
      assert.strictEqual(e.driver, 'presence_sensor_radar_zg205za');
    }
  });
});
