'use strict';
// WHY(P3620 / #767, diag 32f64fe8, _TZ3000_7y90pany ZG-106Z): in a dim room
// the sensor reported ZCL measuredValue raw=3011 (= 2 lux, log-encoded) but
// Homey showed 3011.00 lux for 10 min - 1 h after dropouts, battery flapping
// 85 -> 5 -> 3 -> 100/90%. The generic UnifiedSensorBase ZCL listener
// (_decodeIlluminanceRaw linear-lux heuristic for other Tuya firmwares, raw
// < 5000 returned as-is) raced the driver's correct log conversion, and
// _handleCommonDP stole EF00 DP101=5 / DP102=3 as measure_battery before the
// P3462 internal-mapping guard. Z2M and deCONZ expose this couple ZCL-only
// (illuminance + battery). Static locks: requiring the driver/base here
// would load the whole Homey stack.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');
const driver = read('drivers/illuminance_sensor/device.js');
const base = read('lib/devices/UnifiedSensorBase.js');

describe('P3620 ZG-106Z illuminance 3011 + DP101 battery steal (#767)', () => {
  it('ZCL log formula: raw 3011 = 2 lux, raw 33743 = 2367 lux', () => {
    const toLux = (v) => (v === 0 || v === 0xFFFF ? 0 : Math.round(Math.pow(10, (v - 1) / 10000)));
    assert.strictEqual(toLux(3011), 2);
    assert.strictEqual(toLux(33743), 2367);
    assert.strictEqual(toLux(0), 0);
  });

  it('driver owns the illuminance cluster with log conversion only', () => {
    assert.match(driver, /get clusterHandlers\(\)/);
    assert.match(driver, /illuminanceMeasurement: \{ attributeReport: onIlluminance \}/);
    assert.match(driver, /msIlluminanceMeasurement: \{ attributeReport: onIlluminance \}/);
    assert.match(driver, /_convertToLux\(data\.measuredValue\)/);
    assert.match(driver, /Math\.pow\(10, \(value - 1\) \/ 10000\)/);
  });

  it('DP101 stays internal, DP102 is lux, neither is battery', () => {
    assert.match(driver, /101: \{ capability: null, internal: 'zg106z_dp101_undocumented' \}/);
    assert.match(driver, /102: \{ capability: 'measure_luminance', divisor: 1 \}/);
  });

  it('_handleCommonDP returns early on explicit internal DP mappings', () => {
    assert.match(base, /P3620 \(#767, diag 32f64fe8\)/);
    assert.match(base, /const dpIsInternal = Boolean\(dpMappingEntry/);
    assert.match(base, /if \(dpIsInternal\) \{return;\}/);
  });
});
