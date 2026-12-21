'use strict';

// P3660 (forum #2346 @Stian_Bjorno): _TZE284_1wnh8bqp / _TZE204_1wnh8bqp TS0601
// moved from button_wireless_2 to climate_sensor with ZT08 DP3 battery_state enum.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const { describe, it } = (function pickRunner() {
  if (typeof global.describe === 'function' && typeof global.it === 'function') {
    return { describe: global.describe, it: global.it };
  }
  return require('node:test');
})();

describe('P3660: _TZE284_1wnh8bqp / _TZE204_1wnh8bqp on climate_sensor', () => {
  const bw2 = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/button_wireless_2/driver.compose.json'), 'utf8'));
  const cs = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers/climate_sensor/driver.compose.json'), 'utf8'));
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));

  it('removes all 1wnh8bqp variants from button_wireless_2 (compose and app.json)', () => {
    const inCompose = bw2.zigbee.manufacturerName.filter((m) => String(m).toLowerCase().includes('1wnh8bqp'));
    const appBw2 = app.drivers.find((d) => d.id === 'button_wireless_2');
    const inApp = appBw2.zigbee.manufacturerName.filter((m) => String(m).toLowerCase().includes('1wnh8bqp'));
    assert.deepStrictEqual(inCompose, []);
    assert.deepStrictEqual(inApp, []);
  });

  it('places _TZE284_1wnh8bqp and _TZE204_1wnh8bqp on climate_sensor with TS0601', () => {
    const csMfrs = cs.zigbee.manufacturerName.map((m) => String(m).toLowerCase());
    assert.ok(csMfrs.includes('_tze284_1wnh8bqp'), 'climate_sensor compose missing _tze284_1wnh8bqp');
    assert.ok(csMfrs.includes('_tze204_1wnh8bqp'), 'climate_sensor compose missing _tze204_1wnh8bqp');
    assert.ok(cs.zigbee.productId.includes('TS0601'), 'climate_sensor compose missing TS0601');

    const appCs = app.drivers.find((d) => d.id === 'climate_sensor');
    const appMfrs = appCs.zigbee.manufacturerName.map((m) => String(m).toLowerCase());
    assert.ok(appMfrs.includes('_tze284_1wnh8bqp'), 'app.json climate_sensor missing _tze284_1wnh8bqp');
    assert.ok(appMfrs.includes('_tze204_1wnh8bqp'), 'app.json climate_sensor missing _tze204_1wnh8bqp');
  });

  it('registers curated removal, sacred pins, and reported couples', () => {
    const removals = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/architecture/curated-couple-removals.json'), 'utf8'));
    const entry = removals.removals.find((r) => r.driver === 'button_wireless_2' && (r.mfr || []).some((m) => m.toLowerCase().includes('1wnh8bqp')));
    assert.ok(entry, 'missing curated removal entry for button_wireless_2 1wnh8bqp');

    const sacred = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/architecture/publish-sacred-keep-couples.json'), 'utf8'));
    const couples = sacred.couples || sacred;
    assert.ok(couples.some((c) => c.mfr === '_TZE284_1wnh8bqp' && c.pid === 'TS0601' && c.driverId === 'climate_sensor'));
    assert.ok(couples.some((c) => c.mfr === '_TZE204_1wnh8bqp' && c.pid === 'TS0601' && c.driverId === 'climate_sensor'));
  });

  it('maps 1wnh8bqp to BATTERY_STATE_ENUM in climate_sensor/device.js and ZT08 in EnrichedDPMappings', () => {
    const deviceSrc = fs.readFileSync(path.join(ROOT, 'drivers/climate_sensor/device.js'), 'utf8');
    assert.ok(deviceSrc.includes('1wnh8bqp'), 'climate_sensor/device.js missing 1wnh8bqp BATTERY_STATE_ENUM match');
    const dpSrc = fs.readFileSync(path.join(ROOT, 'lib/tuya/EnrichedDPMappings.js'), 'utf8');
    assert.ok(dpSrc.includes("'_TZE284_1wnh8bqp'"), 'EnrichedDPMappings missing _TZE284_1wnh8bqp');
    assert.ok(dpSrc.includes("'_TZE204_1wnh8bqp'"), 'EnrichedDPMappings missing _TZE204_1wnh8bqp');
  });
});
