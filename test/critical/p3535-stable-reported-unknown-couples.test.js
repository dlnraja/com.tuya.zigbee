'use strict';
// P3535 (stable-v5 port of master P3511 b11c8d84b0, GH#693 / GH#686 / GH#683, diag bcf638c8):
// three couples listed in their source driver were dropped by the publish compaction, so the
// devices paired as "Unknown Zigbee device". A replay of the stable prepare-publish (2026-12-07,
// stable-v5 e86edb68a7, HOMEY_ZIGBEE_MAX_TOTAL_COMBOS=20000) showed all three absent from the
// payload. Fix: sacred-keep pins + reported-couples ledger, as on master. The master P3512 BOT-R15W
// profile is NOT ported (master-first behaviour change).
// Sources: zhc tuya.ts TS0601_air_quality_sensor_3 (_TZE204_vw5ufrvc), zhc hobeian.ts ZG-204ZV
// (_TZE200_rhgsbacq), SmartThings obmaz zigbee-tuya-button (_TZ3000_kt7obmnn / TS0042).
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const COUPLES = [
  ['_TZE204_vw5ufrvc', 'TS0601', 'air_quality_co2', 'GH#693'],
  ['_TZ3000_kt7obmnn', 'TS0042', 'button_wireless_2', 'GH#686'],
  ['_TZE200_rhgsbacq', 'TS0601', 'presence_sensor_radar', 'GH#683'],
];

describe('P3535 (port of P3511) reported Unknown couples survive stable publish compaction', () => {
  it('each exact couple is in its source driver, pinned and in the reported ledger', () => {
    const pins = read('config/architecture/publish-sacred-keep-couples.json').couples;
    const reported = read('data/leads/reported-couples.json').couples;
    for (const [mfr, pid, driverId, gh] of COUPLES) {
      const z = read(`drivers/${driverId}/driver.compose.json`).zigbee;
      assert.ok(z.manufacturerName.includes(mfr), `${mfr} in ${driverId}`);
      assert.ok(z.productId.includes(pid), `${pid} in ${driverId}`);
      assert.ok(pins.some((c) => c.mfr === mfr && c.pid === pid && c.driverId === driverId), `pin ${mfr}`);
      assert.ok(reported.some((c) => c.mfr === mfr && c.pid === pid && c.source.includes(gh)), `ledger ${mfr}`);
    }
  });

  it('each pinned couple is claimed by exactly one sacred-keep driver', () => {
    const pins = read('config/architecture/publish-sacred-keep-couples.json').couples;
    for (const [mfr, pid] of COUPLES) {
      const rows = pins.filter((c) => c.mfr === mfr && c.pid === pid);
      assert.strictEqual(new Set(rows.map((c) => c.driverId)).size, 1, `${mfr}+${pid} single driver`);
    }
  });
});
