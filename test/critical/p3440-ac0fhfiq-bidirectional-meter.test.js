'use strict';
/**
 * P3440 - Tuya bidirectional 150 A clamp meter _TZE204/_TZE284/_TZE28C1000000_ac0fhfiq|TS0601 (Z2M tuya.ts
 * "TS0601_bidirectional_energy meter": DP1 energy /100, DP2 produced /100, DP6 phaseVariant3, DP102 flow).
 * P3447: ported to this branch (device compat). It sat in climate_sensor, so exported energy never showed. Moved to power_meter with its own decode.
 */
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

function fakeMeter(Cls) {
  const d = Object.create(Cls.prototype);
  d._caps = { measure_power: null, meter_power: null, measure_voltage: null, measure_current: null };
  d.getSetting = (k) => (k === 'zb_manufacturer_name' ? '_TZE204_ac0fhfiq' : undefined);
  d.hasCapability = (c) => c in d._caps;
  d.addCapability = async (c) => { d._caps[c] = null; };
  d.safeSetCapabilityValue = (c, v) => { d._caps[c] = v; return Promise.resolve(); };
  d.setStoreValue = async () => {};
  d.getEnergy = () => ({});
  d.setEnergy = async () => {};
  d.log = () => {};
  return d;
}

describe('P3440 ac0fhfiq bidirectional clamp meter', () => {
  it('couples live on power_meter only (moved out of climate_sensor) and are pinned', () => {
    const pm = readJson('drivers/power_meter/driver.compose.json').zigbee.manufacturerName;
    const cs = readJson('drivers/climate_sensor/driver.compose.json').zigbee.manufacturerName;
    for (const m of ['_TZE204_ac0fhfiq', '_TZE284_ac0fhfiq']) { assert.ok(pm.includes(m), m); }
    assert.ok(!cs.some((m) => /ac0fhfiq/i.test(m)));
    const pins = readJson('config/architecture/publish-sacred-keep-couples.json').couples;
    assert.ok(pins.some((c) => c.mfr === '_TZE204_ac0fhfiq' && c.driverId === 'power_meter'));
  });

  it('decodes DP1 energy, DP2 exported energy and the DP6 phaseVariant3 frame', async () => {
    const Cls = require('../../drivers/power_meter/device.js');
    const d = fakeMeter(Cls);
    assert.deepStrictEqual(d.dpMappings[1], { capability: 'meter_power', divisor: 100 });
    // 230.5 V (0x0901), 1.234 A (0x0004D2), 284 W (0x00011C)
    d._handleDP(6, Buffer.from([0x09, 0x01, 0x00, 0x04, 0xd2, 0x00, 0x01, 0x1c]));
    assert.strictEqual(d._caps.measure_voltage, 230.5);
    assert.strictEqual(d._caps.measure_current, 1.234);
    assert.strictEqual(d._caps.measure_power, 284);
    d._handleDP(2, 12345);
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(d._caps['meter_power.exported'], 123.45);
    assert.strictEqual(Cls.decodePhaseVariant3(Buffer.from([1, 2])), null);
  });
});
