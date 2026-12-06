'use strict';
// P3500 (Homey forum 156967 #145, Rastislav_Soltys): MOES ZML4LT2 2-gang module pairs as an unknown
// generic device. Interview: modelId TS0002, manufacturerName _TZ3000_ao0jtacj, EP1 + EP2 both
// genOnOff (0x0006), device id 256, Tuya 0xE000/0xE001, no 0xEF00. Same layout as the sibling
// _TZ3000_criiahcg (Z2M ZM4LT2 = TS0002_switch_module), already on switch_2gang.
// Exact couple on exactly one driver; Apple Home / Siri: standard class + standard capabilities only.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const MFR = '_tz3000_ao0jtacj';
const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));

describe('P3500 _TZ3000_ao0jtacj / TS0002 -> switch_2gang', () => {
  const dirs = fs.readdirSync(path.join(ROOT, 'drivers'));
  const owners = dirs.filter((d) => {
    const f = path.join(ROOT, 'drivers', d, 'driver.compose.json');
    if (!fs.existsSync(f)) { return false; }
    const z = JSON.parse(fs.readFileSync(f, 'utf8')).zigbee || {};
    return (z.manufacturerName || []).some((m) => m.toLowerCase() === MFR);
  });

  it('the couple lives on exactly one driver: switch_2gang', () => {
    assert.deepStrictEqual(owners, ['switch_2gang']);
  });

  it('both letter-case forms and the exact productId TS0002 are declared', () => {
    const z = read('drivers/switch_2gang/driver.compose.json').zigbee;
    assert.ok(z.manufacturerName.includes('_TZ3000_ao0jtacj'));
    assert.ok(z.manufacturerName.includes('_tz3000_ao0jtacj'));
    assert.ok(z.productId.includes('TS0002'));
  });

  it('endpoints cover the interview: EP1 and EP2 each with genOnOff, bound', () => {
    const z = read('drivers/switch_2gang/driver.compose.json').zigbee;
    assert.ok(z.endpoints['1'].clusters.includes(6) && z.endpoints['2'].clusters.includes(6));
    assert.ok(z.endpoints['1'].bindings.includes(6) && z.endpoints['2'].bindings.includes(6));
    assert.ok(!z.endpoints['1'].clusters.includes(0xEF00), 'interview shows no 0xEF00 (not a DP device)');
  });

  it('Apple Home / Siri: socket class, standard onoff per gang, no custom replacement', () => {
    const c = read('drivers/switch_2gang/driver.compose.json');
    assert.strictEqual(c.class, 'socket');
    assert.ok(c.capabilities.includes('onoff'));
    assert.ok(c.capabilities.includes('onoff.gang2'));
  });

  it('app.json carries the couple for the same driver only', () => {
    const app = read('app.json');
    const have = app.drivers.filter((d) => ((d.zigbee || {}).manufacturerName || []).some((m) => m.toLowerCase() === MFR)).map((d) => d.id);
    assert.deepStrictEqual(have, ['switch_2gang']);
  });

  it('SSOT records the couple as sourced from the forum interview, no personal data', () => {
    const o = read('data/ssot/couple-sources.json');
    const e = o.couples[MFR + '|TS0002'];
    assert.ok(e && e.status === 'verified');
    assert.deepStrictEqual(e.drivers, ['switch_2gang']);
    assert.ok(e.sources.some((s) => s.source === 'forum' && s.topic === 156967 && s.post === 145));
    assert.ok(!/[0-9a-f]{2}(:[0-9a-f]{2}){7}/i.test(JSON.stringify(e)));
  });
});
