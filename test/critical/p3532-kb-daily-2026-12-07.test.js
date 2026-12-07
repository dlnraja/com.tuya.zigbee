'use strict';
// P3532 (KB daily 2026-12-07): upstream couples new in zhc da28bc1 placed on exactly one existing driver each,
// next to a sibling of the same zhc definition, pinned against publish compaction, sourced with a commit-pinned URL.
// Plus two zhc decoder backports: Tesla SV60_TVR on the exact-couple trv602z TRV profile (same DP ids/scaling,
// UNCONFIRMED) and ZM25TQ _TZE284_fzo2pocs inverted by default at pairing (zhc 1ad0067, #14022).
// Additive only: nothing is removed.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const COUPLES = [
  ['_TZE284_o82bxgpq', 'TS0601', 'wall_switch_4_gang_tuya'],
  ['_TZE28C1000000_z4octmnr', 'TS0601', 'gas_sensor'],
  ['_TZ3000_bd5rxyna', 'TS011F', 'plug'],
  ['_TZ3000_qdnrzbd3', 'TS0202', 'sensor_motion_presence'],
  ['_TZ3210_3fokyaq6', 'TS0502B', 'light_cct_ts0502b'],
  ['_TZE204_wo2axd51', 'TS0601', 'device_radiator_valve'],
  ['_TYZB01_hww2py6b', 'TS1001', 'remote_dimmer'],
];

function owners(mfr, pid) {
  const want = mfr.toLowerCase();
  const hits = [];
  for (const id of fs.readdirSync(path.join(ROOT, 'drivers'))) {
    const p = path.join(ROOT, 'drivers', id, 'driver.compose.json');
    if (!fs.existsSync(p)) continue;
    let z;
    try { z = JSON.parse(fs.readFileSync(p, 'utf8')).zigbee || {}; } catch { continue; }
    if (!(z.productId || []).includes(pid)) continue;
    if ((z.manufacturerName || []).some((m) => String(m).toLowerCase() === want)) hits.push(id);
  }
  return hits;
}

describe('P3532 KB daily 2026-12-07 upstream couples', () => {
  for (const [mfr, pid, drv] of COUPLES) {
    it(`${mfr}|${pid} lives on ${drv} only, both case forms, exact pid`, () => {
      assert.deepStrictEqual(owners(mfr, pid), [drv]);
      const z = read(`drivers/${drv}/driver.compose.json`).zigbee;
      assert.ok(z.manufacturerName.includes(mfr));
      assert.ok(z.manufacturerName.includes(mfr.toLowerCase()));
      assert.ok(z.productId.includes(pid));
    });
    it(`${mfr}|${pid} is pinned, sourced with a URL and present in app.json for ${drv}`, () => {
      const pins = read('config/architecture/publish-sacred-keep-couples.json').couples;
      assert.ok(pins.some((c) => c.mfr === mfr && c.pid === pid && c.driverId === drv));
      const pin = pins.find((c) => c.mfr === mfr && c.pid === pid && c.driverId === drv);
      assert.match(pin.note, /https:\/\/github\.com\/Koenkk\/zigbee-herdsman-converters\//);
      const key = `${mfr.toLowerCase()}|${pid}`;
      if (/^_t[a-z0-9]{2,5}_[a-z0-9]{4,16}\|/.test(key)) {
        // P3136 ledger keys only take 2-5 character prefixes; _TZE28C1000000_ couples keep their URL in the pin note.
        const e = read('data/ssot/couple-sources.json').couples[key];
        assert.ok(e, 'couple-sources entry');
        assert.ok(e.drivers.includes(drv));
        assert.ok(e.sources.some((s) => /^https:\/\/github\.com\/Koenkk\/zigbee-herdsman-converters\//.test(s.url || '')));
      }
      const app = read('app.json').drivers.find((d) => d.id === drv);
      assert.ok(app && app.zigbee.manufacturerName.includes(mfr) && app.zigbee.productId.includes(pid));
    });
  }

  it('Tesla SV60_TVR resolves to the trv602z profile; TRV602Z couples unchanged; others not', () => {
    const script = `
const Module = require('module');
const orig = Module._load;
Module._load = function (r, ...a) {
  if (r === 'homey') { class B {} return { Device: B, Driver: B, App: B, SimpleClass: B, __: (k) => k }; }
  return orig.call(this, r, ...a);
};
const T = require(require('path').resolve('drivers/device_radiator_valve/device.js'));
const g = (n) => Object.getOwnPropertyDescriptor(T.prototype, n).get;
const prof = (mfr) => g('dpProfile').call({ _resolveMfr: () => mfr });
const maps = (mfr) => { const s = { _resolveMfr: () => mfr }; Object.defineProperty(s, 'dpProfile', { value: prof(mfr) }); return g('dpMappings').call(s); };
const m = maps('_TZE204_wo2axd51');
console.log(JSON.stringify({ tesla: prof('_TZE204_wo2axd51'), up: prof('_tze204_WO2AXD51'), ltw: prof('_TZE204_ltwbm23f'),
  other: prof('_TZE200_aaaaaaaa'), dp4: [m[4].capability, m[4].divisor], dp5: [m[5].capability, m[5].divisor],
  dp6: m[6].capability, dp7: m[7].capability, mode: [0, 1, 4, 5].map((n) => m[2].transform(n)) }));
`;
    const r = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const o = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.equal(o.tesla, 'trv602z');
    assert.equal(o.up, 'trv602z');
    assert.equal(o.ltw, 'trv602z');
    assert.notEqual(o.other, 'trv602z');
    assert.deepStrictEqual(o.dp4, ['target_temperature', 10]);
    assert.deepStrictEqual(o.dp5, ['measure_temperature', 10]);
    assert.equal(o.dp6, 'measure_battery');
    assert.equal(o.dp7, 'child_lock');
    assert.deepStrictEqual(o.mode, ['off', 'auto', 'auto', 'heat']);
  });

  it('ZM25TQ: only _TZE284_fzo2pocs is inverted by default (zhc 1ad0067)', () => {
    const P = require(path.join(ROOT, 'lib/covers/CoverCoupleProfiles'));
    assert.equal(P.invertDefault('_TZE284_fzo2pocs', 'TS0601'), true);
    assert.equal(P.invertDefault('_TZE200_fzo2pocs', 'TS0601'), false);
    assert.deepStrictEqual(P.positionDps('_TZE284_fzo2pocs', 'TS0601'), { setDp: 2, actualDp: 3 });
  });
});
