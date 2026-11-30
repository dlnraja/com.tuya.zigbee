'use strict';
/**
 * P3445 - weekly upstream safety net 2026-11-30 (zigbee-herdsman-converters f368dcd..0d29896).
 * Exact manufacturerName+productId couples whose sibling of the same upstream definition already sits in the
 * target driver (first non-full driver of its chain), pinned in publish-sacred-keep-couples.json; plus the
 * ZT08 signed temperature decode (zhc b0a32b0 / 16cc40a: low 16 bits are signed tenths, high word may be garbage).
 */
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const DC = require('../../lib/drivers/DriverContinuations').load(ROOT);

const COUPLES = [
  ['_TZE2841000000_s4ihi63r', 'TS0601', 'climate_sensor'],
  ['_TZE28C1000000_fwondbzy', 'TS0601', 'presence_sensor_radar'],
  ['_TZE284_q9xty0ad', 'TS0601', 'curtain_motor'],
  ['_TZ3000_9il3ag1z', 'TS0001', 'switch_1gang'],
  ['_TZ3000_hk5bqzvk', 'TS0001', 'switch_1gang'],
  ['_TZ3000_sjb7pafq', 'TS0002', 'switch_2gang'],
  ['_TZE2841000000_kyyu8rbj', 'TS0601', 'water_tank_monitor'],
  ['_TZE2841000000_7uqwvoua', 'TS0601', 'water_tank_monitor'],
  ['_TZE28C1000000_cvub6xbb', 'TS0601', 'wall_thermostat'],
  ['_TZE2841000000_hodyryli', 'TS0601', 'climate_sensor_zt08'],
  ['_TZE2841000000_zm8zpwas', 'TS0601', 'water_valve_smart'],
];

describe('P3445 weekly upstream 2026-11-30', () => {
  const app = readJson('app.json');
  const sacred = readJson('config/architecture/publish-sacred-keep-couples.json').couples;
  for (const [mfr, pid, root] of COUPLES) {
    it(`${mfr}|${pid} ships on the ${root} chain in both case forms and is pinned`, () => {
      const chain = DC.chainOf(root);
      const owner = chain.find((d) => {
        const z = readJson(`drivers/${d}/driver.compose.json`).zigbee;
        return z.manufacturerName.includes(mfr) && z.manufacturerName.includes(mfr.toLowerCase());
      });
      assert.ok(owner, `${mfr} missing on ${chain.join('/')}`);
      const z = readJson(`drivers/${owner}/driver.compose.json`).zigbee;
      assert.ok(z.productId.includes(pid), `${owner} lacks ${pid}`);
      const ad = app.drivers.find((d) => d.id === owner);
      assert.ok(ad && ad.zigbee.manufacturerName.includes(mfr), `${mfr} missing in app.json ${owner}`);
      assert.ok(sacred.some((e) => e.mfr === mfr && e.pid === pid && e.driverId === owner), `${mfr} not pinned`);
    });
  }

  it('TGM50-ZB long id keeps the 1970 time sync of its siblings', () => {
    const src = fs.readFileSync(path.join(ROOT, 'lib/tuya/MCUFormatDatabase.js'), 'utf8');
    assert.match(src, /'_TZE28C1000000_cvub6xbb': \{ format: FORMAT\.Z2M_1970/);
  });

  it('ZT08 temperature DPs decode as signed 16-bit tenths', () => {
    const { signed16Tenths } = require('../../lib/tuya/SignedTemperature');
    assert.strictEqual(signed16Tenths(206), 20.6);
    assert.strictEqual(signed16Tenths(65526), -1); // unsigned read of -1.0 °C (zhc #13971)
    assert.strictEqual(signed16Tenths(-10), -1); // int32 read
    assert.strictEqual(signed16Tenths(0xFFFFFFF6), -1);
    assert.strictEqual(signed16Tenths(0xFFFF0000), 0); // "-0.0" with garbage high word, was -6553.6 (Z2M #33850)
    assert.strictEqual(signed16Tenths(-65536), 0);
    assert.strictEqual(signed16Tenths(Buffer.from([0xff, 0xff, 0xff, 0xec])), -2);
    assert.strictEqual(signed16Tenths(Buffer.from([0x00, 0xcd])), 20.5);
    assert.strictEqual(signed16Tenths('x'), null);
    for (const f of ['drivers/climate_sensor_zt08/device.js', 'drivers/climate_sensor/device.js']) {
      assert.match(fs.readFileSync(path.join(ROOT, f), 'utf8'), /transform: signed16Tenths/, f);
    }
  });
});
