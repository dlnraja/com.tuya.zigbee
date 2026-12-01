'use strict';
// WHY(P3465 / JohanBendz/com.tuya.zigbee#665): GU10 RGBCW lamp interview _TZ3210_ejctepku|TS0505B
// (EP1 OnOff, Level, Color Control 0x0300). The mfr was only on wall_dimmer_tuya, which has no TS0505B,
// so the couple matched no driver. It now lives on exactly one driver: light_rgbcct_ts0505b.
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

describe('P3465 _TZ3210_ejctepku|TS0505B', () => {
  it('is on exactly one driver (light_rgbcct_ts0505b) and pinned', () => {
    const hits = [];
    for (const d of fs.readdirSync(path.join(ROOT, 'drivers'))) {
      const f = path.join(ROOT, 'drivers', d, 'driver.compose.json');
      if (!fs.existsSync(f)) {continue;}
      const z = JSON.parse(fs.readFileSync(f, 'utf8')).zigbee || {};
      const m = (z.manufacturerName || []).map((x) => String(x).toLowerCase());
      const p = (z.productId || []).map((x) => String(x).toUpperCase());
      if (m.includes('_tz3210_ejctepku') && p.includes('TS0505B')) {hits.push(d);}
    }
    assert.deepStrictEqual(hits, ['light_rgbcct_ts0505b']);
    const keep = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/architecture/publish-sacred-keep-couples.json'), 'utf8'));
    assert.ok(keep.couples.some((c) => c.mfr === '_TZ3210_ejctepku' && c.pid === 'TS0505B' && c.driverId === 'light_rgbcct_ts0505b'));
  });
});
