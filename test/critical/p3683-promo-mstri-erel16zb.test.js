'use strict';
// P3683 (2026-12-23): promote two zhc-confirmed couples from provisional-couples.json:
// - _TZE20C1000000_9segdjw4|TS0601 (Nova Digital MS-TRI-ZB, nova_digital.ts#L356 fd62d6d) -> energy_meter_3ch_bidirectional
// - _TZ3218_sfjr4fnz|TS0002 (ENGO EREL-16ZB, engo.ts#L816 fd62d6d) -> wall_switch_1gang_1way (single ep 1 relay)
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const readJ = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

describe('P3683 promote MS-TRI-ZB and EREL-16ZB', () => {
  const app = readJ('app.json');
  const psk = readJ('config/architecture/publish-sacred-keep-couples.json').couples;
  const prov = readJ('data/leads/provisional-couples.json').entries;
  const credits = fs.readFileSync(path.join(ROOT, 'CREDITS.md'), 'utf8');

  const CASES = [
    { mfr: '_TZE20C1000000_9segdjw4', pid: 'TS0601', driver: 'energy_meter_3ch_bidirectional' },
    { mfr: '_TZ3218_sfjr4fnz', pid: 'TS0002', driver: 'wall_switch_1gang_1way' },
  ];

  for (const c of CASES) {
    it(`${c.mfr}|${c.pid} is owned exclusively by ${c.driver} in compose and app.json`, () => {
      const lc = c.mfr.toLowerCase();
      const composeOwners = [];
      for (const dir of fs.readdirSync(path.join(ROOT, 'drivers'))) {
        const fp = path.join(ROOT, 'drivers', dir, 'driver.compose.json');
        if (!fs.existsSync(fp)) continue;
        const z = JSON.parse(fs.readFileSync(fp, 'utf8')).zigbee;
        if (z && (z.productId || []).includes(c.pid) && (z.manufacturerName || []).some((m) => m.toLowerCase() === lc)) {
          composeOwners.push(dir);
        }
      }
      assert.deepStrictEqual(composeOwners, [c.driver]);

      const appOwners = app.drivers
        .filter((d) => d.zigbee && (d.zigbee.productId || []).includes(c.pid) && (d.zigbee.manufacturerName || []).some((m) => m.toLowerCase() === lc))
        .map((d) => d.id);
      assert.deepStrictEqual(appOwners, [c.driver]);

      const compose = readJ(`drivers/${c.driver}/driver.compose.json`);
      assert.ok(compose.zigbee.manufacturerName.includes(c.mfr));
      assert.ok(compose.zigbee.manufacturerName.includes(lc));
    });

    it(`${c.mfr}|${c.pid} is pinned in sacred-keep and marked promoted in provisional-couples`, () => {
      assert.ok(psk.some((e) => e.mfr === c.mfr && e.pid === c.pid && e.driverId === c.driver));
      const pEntry = prov.find((e) => e.mfr === c.mfr && e.pid === c.pid);
      assert.ok(pEntry);
      assert.strictEqual(pEntry.status, 'promoted');
      assert.strictEqual(pEntry.driver, c.driver);
      assert.ok(Array.isArray(pEntry.refs) && pEntry.refs.some((r) => r.includes('zigbee-herdsman-converters')));
    });
  }

  it('wall_switch_1gang_1way declares only endpoint 1 (EREL-16ZB has no ep 2)', () => {
    const w = readJ('drivers/wall_switch_1gang_1way/driver.compose.json');
    assert.deepStrictEqual(Object.keys(w.zigbee.endpoints), ['1']);
    assert.deepStrictEqual(w.capabilities, ['onoff']);
  });

  it('energy_meter_3ch_bidirectional separates MS-TRI-ZB (DP56-61, raw PF) from p3g8xiug (DP125-130, PF/100)', () => {
    const Cls = require('../../drivers/energy_meter_3ch_bidirectional/device');
    const inst = Object.create(Cls.prototype);
    const msTri = inst.profileFor('_TZE20C1000000_9segdjw4');
    assert.strictEqual(msTri.dps[16].cap, 'onoff');
    assert.strictEqual(msTri.dps[56].cap, 'meter_power.a');
    assert.strictEqual(msTri.dps[61].cap, 'meter_power.reverse_c');
    assert.strictEqual(msTri.dps[125], undefined);
    assert.strictEqual(msTri.dps[108].divisor, undefined);

    const p3g = inst.profileFor('_TZE20C1000000_p3g8xiug');
    assert.strictEqual(p3g.dps[125].cap, 'meter_power.a');
    assert.strictEqual(p3g.dps[130].cap, 'meter_power.reverse_c');
    assert.strictEqual(p3g.dps[56], undefined);
    assert.strictEqual(p3g.dps[108].divisor, 100);
  });

  it('credits zigbee-herdsman-converters in CREDITS.md and stays within master app.json ceiling', () => {
    assert.ok(credits.includes('P3683'));
    assert.ok(credits.includes('nova_digital.ts'));
    assert.ok(credits.includes('engo.ts'));
    assert.ok(fs.statSync(path.join(ROOT, 'app.json')).size < 3229468);
  });
});
