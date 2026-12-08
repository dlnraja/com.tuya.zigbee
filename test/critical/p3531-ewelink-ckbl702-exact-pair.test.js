'use strict';
// P3531: exact-pair driver for eWeLink|CK-BL702-SWP-01(7020) (GH#681 john1v, ELIVCO LSPA9).
// Source: zhc woolley.ts BSD29/BSD59 smart plug with metering
// (https://github.com/Koenkk/zigbee-herdsman-converters/blob/master/src/devices/woolley.ts).
// Homey matches manufacturerName x productId per driver. Adding eWeLink to
// plug_energy_monitor would cross that maker with every pid of that driver
// (dozens of unsourced combos). This exact-pair driver (precedent P3422
// ir_blaster_zs06) lists only the 4 eWeLink case forms x this pid, and
// re-exports plug_energy_monitor so runtime/capabilities stay the same.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { describe, it } = require('../_support/dual-runner');

const ROOT = path.resolve(__dirname, '../..');
const ID = 'plug_energy_monitor_ckbl702';
const PID = 'CK-BL702-SWP-01(7020)';
const MFRS = ['eWeLink', 'ewelink', 'EWELINK', 'EWeLink'];
const low = (v) => String(v).trim().toLowerCase();

function compose(id) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', id, 'driver.compose.json'), 'utf8'));
}
function appDriver(id) {
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  return (app.drivers || []).find((d) => d.id === id);
}
function list(v) {
  const raw = Array.isArray(v) ? v : v ? [v] : [];
  return raw.filter((x) => typeof x === 'string');
}

describe('P3531 GH#681 eWeLink|CK-BL702-SWP-01(7020) exact-pair', () => {
  it('exists, re-exports plug_energy_monitor, and is a socket with the same capabilities', () => {
    const dev = fs.readFileSync(path.join(ROOT, 'drivers', ID, 'device.js'), 'utf8');
    const drv = fs.readFileSync(path.join(ROOT, 'drivers', ID, 'driver.js'), 'utf8');
    assert.match(dev, /require\('\.\.\/plug_energy_monitor\/device'\)/);
    assert.match(drv, /require\('\.\.\/plug_energy_monitor\/driver'\)/);
    const c = compose(ID);
    const pem = compose('plug_energy_monitor');
    assert.strictEqual(c.class, 'socket');
    assert.strictEqual(c.class, pem.class);
    assert.deepStrictEqual(c.capabilities, pem.capabilities);
  });

  it('lists only the four eWeLink case forms and only pid CK-BL702-SWP-01(7020)', () => {
    const z = compose(ID).zigbee;
    const mfr = list(z.manufacturerName);
    const pid = list(z.productId);
    assert.deepStrictEqual([...mfr].sort(), [...MFRS].sort());
    assert.deepStrictEqual(pid, [PID]);
    assert.strictEqual(mfr.length * pid.length, 4);
  });

  it('does not add eWeLink to plug_energy_monitor manufacturerName', () => {
    const mfr = list(compose('plug_energy_monitor').zigbee.manufacturerName);
    assert.strictEqual(mfr.filter((m) => low(m) === 'ewelink').length, 0);
  });

  it('is the only owner of the exact couple (any eWeLink casing)', () => {
    const owners = [];
    for (const id of fs.readdirSync(path.join(ROOT, 'drivers'))) {
      const f = path.join(ROOT, 'drivers', id, 'driver.compose.json');
      if (!fs.existsSync(f)) { continue; }
      const z = JSON.parse(fs.readFileSync(f, 'utf8')).zigbee || {};
      const hasM = list(z.manufacturerName).some((m) => low(m) === 'ewelink');
      const hasP = list(z.productId).some((p) => p === PID);
      if (hasM && hasP) { owners.push(id); }
    }
    assert.deepStrictEqual(owners, [ID]);
  });

  it('app.json mirrors compose for the exact-pair driver', () => {
    const c = compose(ID);
    const a = appDriver(ID);
    assert.ok(a, 'missing from app.json');
    assert.deepStrictEqual([...list(a.zigbee.manufacturerName)].sort(), [...list(c.zigbee.manufacturerName)].sort());
    assert.deepStrictEqual(list(a.zigbee.productId), list(c.zigbee.productId));
    assert.strictEqual(a.class, c.class);
    assert.deepStrictEqual(a.capabilities, c.capabilities);
  });

  it('is in the duplicate-signature baseline (same class+caps as plug_energy_monitor, like P3422)', () => {
    const b = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/ci/driver-signature-baseline.json'), 'utf8'));
    assert.ok((b.drivers || []).includes(ID));
    assert.ok((b.drivers || []).includes('plug_energy_monitor'));
    assert.match(String(b._why || ''), /P3531/);
  });
});
