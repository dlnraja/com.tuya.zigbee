'use strict';
// P3471 (2026-12-02 Paris): Tervix 119710 _TZE284_xr5yfele|TS0601 (zigbee-herdsman-converters tuya.ts model 119710)
// sits on wall_thermostat (P3423) but its room temperature is DP16 /10 and its setpoint DP50 /10. The generic BHT map
// read DP16 as the setpoint; the exact couple now uses its own core map (ZHT-S01 path, own DP numbers).
require('../_support/homey-stub').install();
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const map = require(path.join(ROOT, 'lib', 'thermostats', 'ZhtS01Map'));

describe('P3471 Tervix 119710 core DP map', () => {
  it('exact couple resolves DP16 room temperature and DP50 setpoint', () => {
    const dps = map.dataPointsFor('_TZE284_xr5yfele', 'TS0601');
    assert.strictEqual(dps.currentTemperature, 16);
    assert.strictEqual(dps.targetTemperature, 50);
    assert.strictEqual(dps.onOff, 1);
    assert.strictEqual(dps.childlock, 39);
    assert.strictEqual(map.isCoreMapCouple('_tze284_xr5yfele', 'TS0601'), true);
  });
  it('ZHT-S01 keeps DP117/DP111 and radar class mapping stays ZHT-S01 only', () => {
    assert.strictEqual(map.dataPointsFor('_TZE284_rlytpmij', 'TS0601').targetTemperature, 111);
    assert.strictEqual(map.isZhtS01Couple('_TZE284_xr5yfele', 'TS0601'), false);
  });
  it('other pids and mfrs get no core map', () => {
    assert.strictEqual(map.dataPointsFor('_TZE284_xr5yfele', 'TS0003'), null);
    assert.strictEqual(map.dataPointsFor('_TZE204_mpbki2zm', 'TS0601'), null);
  });
  it('couple stays on wall_thermostat', () => {
    const c = require(path.join(ROOT, 'drivers', 'wall_thermostat', 'driver.compose.json'));
    assert.ok(c.zigbee.manufacturerName.some((m) => m.toLowerCase() === '_tze284_xr5yfele'));
  });
  it('device RX: DP16 -> measure_temperature, DP50 -> target_temperature', async () => {
    const Device = require(path.join(ROOT, 'drivers', 'wall_thermostat', 'device.js'));
    const caps = {};
    const fake = Object.create(Device.prototype);
    fake._zhtS01 = true;
    fake._resolveMfrPid = () => ({ mfr: '_TZE284_xr5yfele', pid: 'TS0601' });
    fake.safeSetCapabilityValue = async (c, v) => { caps[c] = v; };
    fake.log = () => {};
    await fake._processZhtS01Response(16, 213);
    await fake._processZhtS01Response(50, 205);
    assert.strictEqual(caps.measure_temperature, 21.3);
    assert.strictEqual(caps.target_temperature, 20.5);
    fake._installDpMappings();
    assert.strictEqual(fake.dpMappings[50].capability, 'target_temperature');
    assert.strictEqual(fake.dpMappings[16].capability, 'measure_temperature');
  });
});

describe('P3471 bastien-home port: Tervix 119710 couple', () => {
  it('sits on wall_thermostat only and its couple-sources row cites an upstream URL', () => {
    const fs = require('fs');
    const owners = fs.readdirSync(path.join(ROOT, 'drivers')).filter((id) => {
      try {
        const z = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', id, 'driver.compose.json'), 'utf8')).zigbee || {};
        return (z.manufacturerName || []).includes('_TZE284_xr5yfele') && (z.productId || []).includes('TS0601');
      } catch (_e) { return false; }
    });
    assert.deepStrictEqual(owners, ['wall_thermostat']);
    const row = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'ssot', 'couple-sources.json'), 'utf8')).couples['_tze284_xr5yfele|TS0601'];
    assert.deepStrictEqual(row.drivers, ['wall_thermostat']);
    assert.ok(row.sources.some((s) => /^https:\/\//.test(s.url || '')));
  });
});
