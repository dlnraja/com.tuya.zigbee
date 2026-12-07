'use strict';
// P3530 (owner approved 2026-12-06, GH#680 / GH#681), curated moves per EXACT couple:
// #680: _TZ3000_cicwjqth + TS011F is the GreenSun HSC-ZW-EU single outdoor plug with power monitoring
//   (zhc tuya.ts TS011F_plug_1 whitelabel), not a 3-port USB dongle. usb_dongle_triple -> plug_energy_monitor.
//   Cross-product check: the only sourced couple of that maker is TS011F (data/ssot/couple-sources.json,
//   Z2M); every other pid it had on usb_dongle_triple is an unsourced cartesian combo and is also a pid
//   of plug_energy_monitor, so no combination is lost.
// #681: modelId CK-BL702-SWP-01(7020) is the Woolley BSD29/BSD59 smart plug with metering (zhc woolley.ts):
//   the pid leaves button_wireless_2 and stays on plug_energy_monitor. No manufacturer of button_wireless_2
//   has a sourced couple with this pid (kb/couples.json only lists eWeLink|CK-BL702-SWP-01(7020), and
//   eWeLink is not in that driver).
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const zig = (d) => read(`drivers/${d}/driver.compose.json`).zigbee;
const MFR = '_tz3000_cicwjqth';
const PID = 'CK-BL702-SWP-01(7020)';
const has = (list, v) => (list || []).some((x) => String(x).toLowerCase() === v.toLowerCase());

describe('P3530 GH#680 _TZ3000_cicwjqth TS011F -> plug_energy_monitor', () => {
  it('maker left usb_dongle_triple, is on plug_energy_monitor with TS011F, and is in no other driver', () => {
    assert.ok(!has(zig('usb_dongle_triple').manufacturerName, MFR));
    const pem = zig('plug_energy_monitor');
    assert.ok(has(pem.manufacturerName, MFR));
    assert.ok(pem.productId.includes('TS011F'));
    const owners = fs.readdirSync(path.join(ROOT, 'drivers')).filter((d) => {
      const p = path.join(ROOT, 'drivers', d, 'driver.compose.json');
      if (!fs.existsSync(p)) { return false; }
      try { const z = JSON.parse(fs.readFileSync(p, 'utf8')).zigbee || {}; return has(z.manufacturerName, MFR); } catch (_e) { return false; }
    });
    assert.deepStrictEqual(owners, ['plug_energy_monitor']);
  });

  it('every pid the maker had on usb_dongle_triple is still a pid of plug_energy_monitor (no combination lost)', () => {
    const pids = ['TS0111', 'TS0101', 'TS0601', 'S26R2ZB', 'S31 Lite zb', 'S40LITE', 'S60ZBTPF', 'S60ZBTPG', 'TS011F'];
    const pem = zig('plug_energy_monitor').productId;
    for (const p of pids) { assert.ok(pem.includes(p), p); }
  });

  it('only TS011F is a sourced couple of the maker (Z2M)', () => {
    const c = read('data/ssot/couple-sources.json').couples;
    const keys = Object.keys(c).filter((k) => k.split('|')[0].toLowerCase() === MFR);
    assert.deepStrictEqual(keys.map((k) => k.split('|')[1]), ['TS011F']);
  });

  it('is a curated removal with source and owner reason, evidenced, pinned and in the reported ledger', () => {
    const rem = read('config/architecture/curated-couple-removals.json').removals
      .find((r) => r.driver === 'usb_dongle_triple' && (r.mfr || []).some((m) => m.toLowerCase() === MFR));
    assert.ok(rem && /tuya\.ts/.test(rem.source) && /owner approved 2026-12-06 GH#680/.test(rem.why));
    const ev = read('data/couple-removal-evidence.json').entries
      .find((e) => e.couple === '_TZ3000_cicwjqth|TS011F' && e.driver === 'usb_dongle_triple');
    assert.ok(ev && /owner approved 2026-12-06 GH#680/.test(ev.verdict));
    const pins = read('config/architecture/publish-sacred-keep-couples.json').couples;
    assert.ok(pins.some((c) => c.mfr === '_TZ3000_cicwjqth' && c.pid === 'TS011F' && c.driverId === 'plug_energy_monitor'));
    assert.ok(read('data/leads/reported-couples.json').couples.some((c) => c.mfr === '_TZ3000_cicwjqth' && c.pid === 'TS011F' && /GH#680/.test(c.source)));
  });
});

describe('P3530 GH#681 CK-BL702-SWP-01(7020) pid leaves button_wireless_2', () => {
  it('pid is off button_wireless_2 and on plug_energy_monitor', () => {
    assert.ok(!has(zig('button_wireless_2').productId, PID));
    assert.ok(has(zig('plug_energy_monitor').productId, PID));
  });

  it('no sourced couple of button_wireless_2 uses the pid', () => {
    const bw = zig('button_wireless_2').manufacturerName.map((m) => m.toLowerCase());
    const c = read('data/ssot/couple-sources.json').couples;
    const hit = Object.keys(c).filter((k) => k.split('|')[1] && k.split('|')[1].toLowerCase() === PID.toLowerCase()
      && bw.includes(k.split('|')[0].toLowerCase()));
    assert.deepStrictEqual(hit, []);
    const kb = Object.keys(read('data/kb/couples.json').couples).filter((k) => k.toLowerCase().endsWith(`|${PID.toLowerCase()}`));
    for (const k of kb) { assert.ok(!bw.includes(k.split('|')[0].toLowerCase()), k); }
  });

  it('is a curated pid removal with source and owner reason, and evidenced', () => {
    const rem = read('config/architecture/curated-couple-removals.json').removals
      .find((r) => r.driver === 'button_wireless_2' && has(r.pid, PID));
    assert.ok(rem && /woolley\.ts/.test(rem.source) && /owner approved 2026-12-06 GH#681/.test(rem.why));
    const ev = read('data/couple-removal-evidence.json').entries
      .find((e) => e.couple === `eWeLink|${PID}` && e.driver === 'button_wireless_2');
    assert.ok(ev && /owner approved 2026-12-06 GH#680\/#681/.test(ev.verdict));
  });
});

describe('P3530 app.json mirrors the compose lists of the three drivers', () => {
  it('manufacturerName / productId equal', () => {
    const idx = {};
    for (const d of read('app.json').drivers) { idx[d.id] = d.zigbee; }
    for (const d of ['usb_dongle_triple', 'plug_energy_monitor', 'button_wireless_2']) {
      assert.deepStrictEqual(idx[d].manufacturerName, zig(d).manufacturerName, d);
      assert.deepStrictEqual(idx[d].productId, zig(d).productId, d);
    }
  });
});
