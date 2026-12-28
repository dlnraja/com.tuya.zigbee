'use strict';
// P3720: promote EyZEE TS011F-GPO (_TZ3000_6ycqll7a|TS011F) -> double_power_point_2.
// Source: zigbee-herdsman-converters src/devices/tuya.ts#L5731 @57528d8 (tuyaOnOff left/right,
// endpoint right:1 left:2, no metering) + https://www.zigbee2mqtt.io/devices/TS011F-GPO.html.
require('../_support/homey-stub').install();
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const rj = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const DRV = 'double_power_point_2';
const MFR = '_tz3000_6ycqll7a';
const VARIANTS = ['_TZ3000_6ycqll7a', '_tz3000_6ycqll7a', '_TZ3000_6YCQLL7A', '_tz3000_6YCQLL7A'];
const ZHC = 'https://github.com/Koenkk/zigbee-herdsman-converters/blob/57528d83a0232e0e3e8c536d4f392cdd7b76daac/src/devices/tuya.ts#L5731';
const lc = (a) => (a || []).map((x) => String(x).toLowerCase());

describe('P3720 promotion _TZ3000_6ycqll7a|TS011F -> double_power_point_2', () => {
  it('lists the same case variants as _TZ3000_46vasa5h in driver.compose.json and app.json', () => {
    const compose = rj(`drivers/${DRV}/driver.compose.json`).zigbee;
    const app = rj('app.json').drivers.find((d) => d.id === DRV).zigbee;
    for (const list of [compose.manufacturerName, app.manufacturerName]) {
      for (const v of VARIANTS) {assert.ok(list.includes(v), `missing ${v}`);}
      for (const v of ['_TZ3000_46vasa5h', '_tz3000_46vasa5h', '_TZ3000_46VASA5H', '_tz3000_46VASA5H', '_TZ3000_k6fvknrr']) {
        assert.ok(list.includes(v), `existing sibling ${v} must stay`);
      }
    }
    assert.ok(compose.productId.includes('TS011F'));
    assert.deepStrictEqual(Object.keys(compose.endpoints).sort(), ['1', '2']);
    assert.ok(compose.endpoints['1'].clusters.includes(6) && compose.endpoints['2'].clusters.includes(6));
    assert.ok(compose.devices && compose.devices.socketTwo, 'socketTwo sub-device kept');
  });

  it('is not listed by any other driver', () => {
    for (const id of fs.readdirSync(path.join(ROOT, 'drivers'))) {
      if (id === DRV) {continue;}
      const f = path.join(ROOT, 'drivers', id, 'driver.compose.json');
      if (!fs.existsSync(f)) {continue;}
      const z = JSON.parse(fs.readFileSync(f, 'utf8')).zigbee || {};
      assert.ok(!lc(z.manufacturerName).includes(MFR), `${MFR} also in ${id}`);
    }
    for (const d of rj('app.json').drivers) {
      if (d.id === DRV) {continue;}
      assert.ok(!lc(d.zigbee && d.zigbee.manufacturerName).includes(MFR), `${MFR} also in app.json ${d.id}`);
    }
  });

  it('maps the second socket to endpoint 2 and only uses the onOff cluster', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers/double_power_point_2/device.js'), 'utf8');
    assert.match(src, /subDeviceId === 'socketTwo' \? 2 : 1/);
    assert.ok(!/METERING|ELECTRICAL_MEASUREMENT/.test(src), 'driver does not depend on metering clusters');
  });

  it('records the promotion with an external source URL (couple-sources, provisional, sacred keep, credits)', () => {
    const cs = rj('data/ssot/couple-sources.json').couples;
    const entry = cs[`${MFR}|TS011F`];
    assert.ok(entry, 'couple-sources entry required by autonomous-review couples gate');
    assert.ok(entry.sources.some((s) => s.url === ZHC), 'pinned zhc URL');
    assert.deepStrictEqual(entry.drivers, [DRV]);
    const prov = rj('data/leads/provisional-couples.json').entries.find((e) => e.mfr === '_TZ3000_6ycqll7a' && e.pid === 'TS011F');
    assert.strictEqual(prov.status, 'promoted');
    assert.strictEqual(prov.driver, DRV);
    assert.strictEqual(prov.confidence, 0.95);
    assert.strictEqual(prov.at, '2026-12-28');
    assert.ok(prov.refs.includes(ZHC));
    const pins = rj('config/architecture/publish-sacred-keep-couples.json').couples;
    assert.ok(pins.some((e) => e.mfr.toLowerCase() === MFR && e.pid === 'TS011F' && e.driverId === DRV));
    assert.ok(fs.readFileSync(path.join(ROOT, 'CREDITS.md'), 'utf8').includes('P3720'));
  });
});
