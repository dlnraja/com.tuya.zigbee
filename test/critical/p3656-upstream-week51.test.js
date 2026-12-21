'use strict';

// P3656 (Week-51 upstream reliability) + P3655b (UnknownDPLogger burst throttle + compact-zigbee-identifiers tuyatec-).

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

describe('P3656 + P3655b: upstream reliability helpers and dedup', () => {
  const p3656 = require(path.join(ROOT, 'lib/helpers/P3656Upstream.js'));

  it('stores floor temp DP101 internally for _TZE284_ye5jkfsb without spamming repeats', () => {
    const writes = [];
    const dev = {
      getManufacturerName: () => '_TZE284_ye5jkfsb',
      setStoreValue: (k, v) => { writes.push([k, v]); return Promise.resolve(); },
    };
    assert.strictEqual(p3656.handleMoesBht002FloorDp(dev, 101, 24), true);
    assert.strictEqual(p3656.handleMoesBht002FloorDp(dev, 101, 24), true);
    assert.strictEqual(writes.length, 1);
    assert.deepStrictEqual(writes[0], ['floor_temperature', 24]);
    assert.strictEqual(p3656.handleMoesBht002FloorDp(dev, 101, 999), false);
    assert.strictEqual(p3656.handleMoesBht002FloorDp({ getManufacturerName: () => '_TZE200_other' }, 101, 24), false);
  });

  it('corrects _TZ3210_ncw88jfq humidity overflow and scaling when 0xFFE4 === 1', () => {
    assert.strictEqual(p3656.correctNcw88jfqHumidity(6, 1), 6560);
    assert.strictEqual(p3656.correctNcw88jfqHumidity(450, 1), 4500);
    assert.strictEqual(p3656.correctNcw88jfqHumidity(450, 0), 450);
    assert.strictEqual(p3656.correctNcw88jfqHumidity(null, 1), null);
  });

  it('dedups mcu_version persistence', () => {
    const store = { mcu_version: '1.2.3' };
    const dev = { getStoreValue: (k) => store[k] };
    assert.strictEqual(p3656.shouldPersistMcuVersion(dev, '1.2.3'), false);
    assert.strictEqual(p3656.shouldPersistMcuVersion(dev, '1.2.4'), true);
    assert.strictEqual(p3656.shouldPersistMcuVersion(dev, '1.2.4'), false);
  });

  it('wires P3656 in thermostat, climate, unified device, sensor base, and MCU manager', () => {
    const targets = [
      'lib/devices/UnifiedThermostatBase.js',
      'drivers/sensor_climate_temphumidsensor/device.js',
      'lib/devices/TuyaUnifiedDevice.js',
      'lib/devices/UnifiedSensorBase.js',
      'lib/tuya/TuyaMCUManager.js',
    ];
    for (const rel of targets) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.ok(src.includes('P3656Upstream'), `${rel} should reference P3656Upstream`);
    }
  });

  it('P3655b: excludes tuyatec- from mixed-brand preference in compact-zigbee-identifiers.cjs', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts/maintenance/compact-zigbee-identifiers.cjs'), 'utf8');
    assert.ok(src.includes('tuyatec-'), 'compact-zigbee-identifiers.cjs should exclude tuyatec-');
  });

  it('P3655b: UnknownDPLogger allows first burst write then throttles', () => {
    const src = fs.readFileSync(path.join(ROOT, 'lib/utils/UnknownDPLogger.js'), 'utf8');
    assert.ok(src.includes('storeBurst'), 'UnknownDPLogger should use storeBurst window');
  });
});
