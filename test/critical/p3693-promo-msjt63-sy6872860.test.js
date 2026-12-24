'use strict';
// P3693: Promote MoveSmart MS-JT-63 (_TZE204_lnsk1ead|TS0601 -> energy_meter_din)
// and Sygonix SY-6872860 (_TZE284_hva0ao7p|TS0601 -> curtain_motor_2).
require('../_support/homey-stub').install();
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const rj = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const DinDevice = require(path.join(ROOT, 'drivers/energy_meter_din/device.js'));
const CurtainDevice = require(path.join(ROOT, 'drivers/curtain_motor/device.js'));
const { isBatteryCoverMfr } = require(path.join(ROOT, 'lib/helpers/batteryPowerSource.js'));

function fakeDin(mfr) {
  const set = {};
  const sent = [];
  const d = Object.create(DinDevice.prototype);
  Object.assign(d, {
    getSetting: (k) => (k === 'zb_manufacturer_name' ? mfr : null),
    getStore: () => ({}),
    getData: () => ({}),
    hasCapability: () => true,
    safeSetCapabilityValue: async (c, v) => { set[c] = v; },
    log: () => {},
    tuyaEF00Manager: { sendDP: async (dp, v, t) => { sent.push([dp, v, t]); } },
  });
  return { d, set, sent };
}

function fakeCurtain(mfr) {
  const c = Object.create(CurtainDevice.prototype);
  Object.assign(c, {
    getManufacturerName: () => mfr,
    getSetting: (k) => (k === 'zb_manufacturer_name' ? mfr : null),
    getData: () => ({ manufacturerName: mfr, productId: 'TS0601' }),
    hasCapability: (cap) => cap === 'measure_battery',
  });
  return c;
}

describe('P3693 MS-JT-63 and SY-6872860 promotions', () => {
  it('decodes MS-JT-63 DP6 like zhc phaseVariant3 (24-bit current and power)', () => {
    // 230.0 V (0x08fc), 70.000 A (0x011170 -> >16-bit), 70000 W (0x011170 -> >16-bit)
    const buf = Buffer.from([0x08, 0xfc, 0x01, 0x11, 0x70, 0x01, 0x11, 0x70]);
    assert.deepStrictEqual(DinDevice.decodeMsJt63Phase(buf), { voltage: 230, current: 70, power: 70000 });
    assert.deepStrictEqual(DinDevice.decodeMsJt63Phase(buf.toString('base64')), { voltage: 230, current: 70, power: 70000 });
    assert.strictEqual(DinDevice.decodeMsJt63Phase(Buffer.from([1, 2, 3])), null);
  });

  it('routes _TZE204_lnsk1ead MS-JT-63 DPs cleanly and writes relay on DP16', async () => {
    const { d, set, sent } = fakeDin('_TZE204_lnsk1ead');
    assert.strictEqual(d._dinVariant(), 'msjt63');
    d._handleDP(1, 54321);
    d._handleDP(6, Buffer.from([0x08, 0xfc, 0x00, 0x03, 0xe8, 0x00, 0x00, 0xe6]));
    d._handleDP(16, true);
    d._handleDP(10, 4); // fault ignored
    d._handleDP(102, 5); // recover_cnt ignored
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(set.meter_power, 543.21);
    assert.strictEqual(set.measure_voltage, 230);
    assert.strictEqual(set.measure_current, 1);
    assert.strictEqual(set.measure_power, 230);
    assert.strictEqual(set.onoff, true);
    await d._setOnOff(false);
    assert.deepStrictEqual(sent, [[16, 0, 'bool']]);
  });

  it('treats _TZE284_hva0ao7p SY-6872860 as battery tubular roller (DP1/2/3/5/13)', () => {
    assert.strictEqual(isBatteryCoverMfr('_TZE284_hva0ao7p'), true);
    const c = fakeCurtain('_TZE284_hva0ao7p');
    assert.strictEqual(c._isBatteryTubularRoller(), true);
    assert.strictEqual(c.mainsPowered, false);
    const map = c._baseDpMappings();
    assert.strictEqual(map[1].transform(0), 'up');
    assert.strictEqual(map[1].transform(1), 'idle');
    assert.strictEqual(map[1].transform(2), 'down');
    assert.strictEqual(map[2].capability, 'windowcoverings_set');
    assert.strictEqual(map[3].capability, 'windowcoverings_set');
    assert.strictEqual(map[13].capability, 'measure_battery');
  });

  it('keeps manifests, sacred pins, provisional-couples, and CREDITS consistent', () => {
    const em = rj('drivers/energy_meter_din/driver.compose.json').zigbee;
    assert.ok(em.manufacturerName.includes('_TZE204_lnsk1ead') && em.manufacturerName.includes('_tze204_lnsk1ead'));
    const cm2 = rj('drivers/curtain_motor_2/driver.compose.json').zigbee;
    assert.ok(cm2.manufacturerName.includes('_TZE284_hva0ao7p') && cm2.manufacturerName.includes('_tze284_hva0ao7p'));
    const app = rj('app.json');
    assert.ok(app.drivers.find((d) => d.id === 'energy_meter_din').zigbee.manufacturerName.includes('_TZE204_lnsk1ead'));
    assert.ok(app.drivers.find((d) => d.id === 'curtain_motor_2').zigbee.manufacturerName.includes('_TZE284_hva0ao7p'));
    const pins = rj('config/architecture/publish-sacred-keep-couples.json').couples;
    assert.ok(pins.some((e) => e.mfr === '_TZE204_lnsk1ead' && e.pid === 'TS0601' && e.driverId === 'energy_meter_din'));
    assert.ok(pins.some((e) => e.mfr === '_TZE284_hva0ao7p' && e.pid === 'TS0601' && e.driverId === 'curtain_motor_2'));
    const prov = rj('data/leads/provisional-couples.json').entries;
    const ms = prov.find((e) => e.mfr === '_TZE204_lnsk1ead');
    const sy = prov.find((e) => e.mfr === '_TZE284_hva0ao7p');
    assert.strictEqual(ms.status, 'promoted');
    assert.strictEqual(ms.driver, 'energy_meter_din');
    assert.strictEqual(sy.status, 'promoted');
    assert.strictEqual(sy.driver, 'curtain_motor_2');
    assert.ok(fs.readFileSync(path.join(ROOT, 'CREDITS.md'), 'utf8').includes('P3693'));
  });
});
