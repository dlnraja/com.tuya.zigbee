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

describe('P3475 garage pulse trigger covers the 5th TS0603 sibling', () => {
  const { isPulseTrigger, dp1Value } = require('../../lib/garage/garageTrigger');
  it('_TZE608_pnthwqsg|TS0603 writes DP1=true for open and close', () => {
    assert.strictEqual(isPulseTrigger('_TZE608_pnthwqsg', 'TS0603'), true);
    assert.strictEqual(dp1Value(true, true), true);
    assert.strictEqual(isPulseTrigger('_TZE608_pnthwqsg', 'TS0601'), false);
  });
});

describe('P3475 catalog-gap-report parser (data only)', () => {
  const { parseZ2m, parseBlakadder } = require('../../tools/ci/catalog-gap-report');
  const os = require('os');
  it('reads fingerprints, whitelabel mfr lists, skips ZG-204 and flags per-mfr branching', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3472-'));
    fs.writeFileSync(path.join(dir, 'x.ts'), [
      'export const definitions = [',
      '    {',
      '        zigbeeModel: ["TS011F"],',
      '        fingerprint: tuya.fingerprint("TS011F", ["_TZ3000_aaaaaaaa"]),',
      '        model: "P1",',
      '        whiteLabel: [tuya.whitelabel("V", "W1", "Plug", ["_TZ3000_bbbbbbbb"])],',
      '    },',
      '    {',
      '        fingerprint: tuya.fingerprint("TS0601", ["_TZE200_cccccccc"]),',
      '        model: "ZG-204ZX",',
      '    },',
      '    {',
      '        fingerprint: tuya.fingerprint("TS0601", ["_TZE200_dddddddd"]),',
      '        model: "M2",',
      '        meta: {tuyaDatapoints: [[1, "state", x], [3, "temperature", y]]},',
      '        configure: (d) => { if (d.manufacturerName === "_TZE200_dddddddd") return; },',
      '    },',
      '];',
    ].join('\n'));
    const defs = parseZ2m(dir);
    assert.deepStrictEqual(defs[0].couples, [['_TZ3000_aaaaaaaa', 'TS011F'], ['_TZ3000_bbbbbbbb', 'TS011F']]);
    assert.strictEqual(defs[1].excluded, true);
    assert.strictEqual(defs[2].perMfr, true);
    assert.deepStrictEqual(defs[2].dps, ['1:state', '3:temperature']);
    const bk = path.join(dir, 'db.js');
    fs.writeFileSync(bk, 'window.database = {"a": {"model": "AM25", "zigbeemodel": ["TS0601","_TZE200_zuz7f94z"]}}');
    assert.deepStrictEqual([...parseBlakadder(bk).keys()], ['_tze200_zuz7f94z|TS0601']);
  });
});
