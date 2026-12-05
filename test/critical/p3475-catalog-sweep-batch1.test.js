'use strict';
const { describe, it } = require('../_support/dual-runner');
/**
 * P3475 (t1117u catalog sweep, batch 1): couples added from zigbee-herdsman-converters
 * (Koenkk) definitions whose siblings already live on the same driver. Each couple must be
 * declared by exactly one driver (one couple = one driver) and mirrored in app.json.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const ADDED = [
  ['garage_door_opener', '_TZE608_pnthwqsg', 'TS0603'],
  ['switch_1gang', '_TZ3000_hk5bqzvk', 'TS0001'],
  ['switch_1gang', '_TZ3000_9il3ag1z', 'TS0001'],
  ['switch_2gang', '_TZ3000_sjb7pafq', 'TS0002'],
  ['rain_sensor', '_TZD200_gt1gge3x', 'TS0601'],
  ['zigbee_repeater', '_TZ3000_kxlmv9ag', 'TS0207'],
  ['zigbee_repeater', '_TZ3000_wmlc9p9z', 'TS0207'],
  ['zigbee_repeater', '_TZ3000_shopg9ss', 'TS0207'],
  ['zigbee_repeater', '_TZ3000_r80pzsb9', 'TS0207'],
  ['zigbee_repeater', '_TZ3000_sgpbz53b', 'TS0207'],
];

function composes() {
  const out = [];
  for (const d of fs.readdirSync(path.join(ROOT, 'drivers'))) {
    const p = path.join(ROOT, 'drivers', d, 'driver.compose.json');
    if (fs.existsSync(p)) out.push([d, JSON.parse(fs.readFileSync(p, 'utf8'))]);
  }
  return out;
}

describe('P3475 catalog sweep batch 1 couples', () => {
  const all = composes();
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  for (const [drv, mfr, pid] of ADDED) {
    it(`${mfr}|${pid} is on ${drv} only`, () => {
      const owners = all.filter(([, c]) => {
        const z = c.zigbee || {};
        return (z.manufacturerName || []).some((m) => m.toLowerCase() === mfr.toLowerCase())
          && (z.productId || []).some((p) => p.toUpperCase() === pid);
      }).map(([d]) => d);
      assert.deepStrictEqual(owners, [drv]);
      const ad = app.drivers.find((d) => d.id === drv);
      assert.ok(ad.zigbee.manufacturerName.includes(mfr), 'app.json mirrors compose');
    });
  }
});
