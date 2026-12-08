'use strict';
// P3549: the 4 long ZS06 identifiers on TS1201 move from ir_blaster to the
// exact-pair driver ir_blaster_zs06 (same runtime, P3422 precedent).
// Sources (D3): Z2M zigbee-herdsman-converters tuya.ts model ZS06 (TS1201,
// 9 fingerprints) and ZHA zhaquirks/tuya/ts1201.py ZosungIRBlaster_ZS06
// (MODELS_INFO lists 5 long identifiers, incl. these 4).
// Out of scope on purpose (follow-ups, NOT moved here): _TZ3290_rlkmy85q4pzoxobl
// (on button_wireless_2, also a ZS06 per Z2M+ZHA), _TZ3290_jxvzqatwgsaqzx1u /
// _TZ3290_lypnqvlem5eq1ree (on climate_sensor), _TZ3290_yac64inudpovoaba (on
// button_wireless_2), _TZ3290_s6ezpa3j (short id, on ir_blaster).
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const app = JSON.parse(read('app.json'));
const ir = JSON.parse(read('drivers/ir_blaster/driver.compose.json'));
const zs06 = JSON.parse(read('drivers/ir_blaster_zs06/driver.compose.json'));
const appIr = app.drivers.find((x) => x.id === 'ir_blaster');
const appZs06 = app.drivers.find((x) => x.id === 'ir_blaster_zs06');

const FOUR = [
  '_TZ3290_7v1k4vufotpowp9z',
  '_TZ3290_acv1iuslxi3shaaj',
  '_TZ3290_gnl5a6a5xvql7c2a',
  '_TZ3290_nba3knpsarkawgnt',
];
const VARIANTS = (m) => [m, m.toLowerCase(), m.toUpperCase(), '_tz3290_' + m.slice('_TZ3290_'.length).toUpperCase()];
const OLD_TWO = ['_TZ3290_8xzb2ghn', '_TZ3290_uc8lwbi2'];

describe('P3549 ZS06 long identifiers move to ir_blaster_zs06', () => {
  it('hosts the 4 couples on ir_blaster_zs06 only (compose + app.json, all 4 case variants)', () => {
    for (const m of FOUR) {
      for (const v of VARIANTS(m)) {
        assert.ok(zs06.zigbee.manufacturerName.includes(v), `zs06 compose has ${v}`);
        assert.ok(appZs06.zigbee.manufacturerName.includes(v), `zs06 app.json has ${v}`);
        assert.ok(!ir.zigbee.manufacturerName.includes(v), `ir_blaster compose must not have ${v}`);
        assert.ok(!appIr.zigbee.manufacturerName.includes(v), `ir_blaster app.json must not have ${v}`);
      }
    }
    assert.strictEqual(zs06.zigbee.manufacturerName.length, 24, 'zs06 keeps 2 old + 4 new couples x 4 variants');
    assert.strictEqual(appZs06.zigbee.manufacturerName.length, 24);
  });
  it('keeps the 2 P3422 couples on ir_blaster_zs06 only', () => {
    for (const m of OLD_TWO) {
      for (const v of VARIANTS(m)) {
        assert.ok(zs06.zigbee.manufacturerName.includes(v), `zs06 has ${v}`);
        assert.ok(!ir.zigbee.manufacturerName.includes(v), `ir_blaster must not have ${v}`);
      }
    }
  });
  it('keeps zs06 TS1201-only with the same capabilities as ir_blaster (P3404 invariants)', () => {
    assert.ok(zs06.zigbee.productId.includes('TS1201'));
    assert.deepStrictEqual([...new Set(zs06.zigbee.productId.map((x) => x.toUpperCase()))], ['TS1201']);
    assert.deepStrictEqual(zs06.capabilities, ir.capabilities, 'same capabilities as ir_blaster');
    assert.deepStrictEqual(zs06.zigbee.endpoints, { 1: { clusters: [0, 1, 6, 57348, 60672] } });
  });
  it('keeps ir_blaster intact otherwise (acv1biec stays, pid list untouched)', () => {
    assert.ok(ir.zigbee.manufacturerName.includes('_TZ3290_acv1biec'));
    assert.ok(ir.zigbee.manufacturerName.includes('_tz3290_acv1biec'));
    assert.strictEqual(ir.zigbee.manufacturerName.length, 143);
    assert.ok(ir.zigbee.productId.includes('TS1201'));
  });
  it('leaves the out-of-scope ZS06 couples where they are (follow-ups, not moved)', () => {
    const btn2 = JSON.parse(read('drivers/button_wireless_2/driver.compose.json'));
    const climate = JSON.parse(read('drivers/climate_sensor/driver.compose.json'));
    assert.ok(btn2.zigbee.manufacturerName.some((m) => m.toLowerCase() === '_tz3290_rlkmy85q4pzoxobl'), 'rlkmy85q4pzoxobl stays on button_wireless_2');
    assert.ok(btn2.zigbee.manufacturerName.some((m) => m.toLowerCase() === '_tz3290_yac64inudpovoaba'), 'yac64inudpovoaba stays on button_wireless_2');
    assert.ok(climate.zigbee.manufacturerName.some((m) => m.toLowerCase() === '_tz3290_jxvzqatwgsaqzx1u'), 'jxvzqatwgsaqzx1u stays on climate_sensor');
    assert.ok(climate.zigbee.manufacturerName.some((m) => m.toLowerCase() === '_tz3290_lypnqvlem5eq1ree'), 'lypnqvlem5eq1ree stays on climate_sensor');
    assert.ok(ir.zigbee.manufacturerName.some((m) => m.toLowerCase() === '_tz3290_s6ezpa3j'), 's6ezpa3j (short) stays on ir_blaster');
  });
  it('records removal evidence for the 4 mfrs on ir_blaster (couple-removal guard)', () => {
    const ev = require('../../scripts/maintenance/couple-removal-evidence');
    const s = ev.load();
    for (const m of FOUR) {
      assert.ok(ev.hasEvidence(s, m, 'ir_blaster'), `evidence for ${m} on ir_blaster`);
      const entry = s.entries.find((e) => e.couple === `${m}|TS1201` && e.driver === 'ir_blaster');
      assert.ok(entry, `entry for ${m}|TS1201`);
      assert.strictEqual(entry.pr, 'P3549');
      assert.ok(/ts1201\.py/.test(entry.sources.zha), 'ZHA ts1201.py cited');
      assert.ok(/ZS06/.test(entry.sources.z2m), 'Z2M ZS06 cited');
    }
  });
  it('cites the Z2M ZS06 source in the zs06 driver comments', () => {
    for (const f of ['drivers/ir_blaster_zs06/device.js', 'drivers/ir_blaster_zs06/driver.js']) {
      const src = read(f);
      assert.ok(src.includes('zigbee2mqtt.io/devices/ZS06.html'), `${f} cites Z2M ZS06`);
      assert.ok(src.includes('P3549'), `${f} mentions P3549`);
    }
  });
});
