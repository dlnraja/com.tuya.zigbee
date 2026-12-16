'use strict';
// WHY(P3620 / #767, diag 32f64fe8, _TZ3000_7y90pany ZG-106Z): in a dim room
// the sensor reported ZCL measuredValue raw=3011 (= 2 lux, log-encoded) but
// Homey showed 3011.00 lux for 10 min - 1 h after every dropout. The generic
// UnifiedSensorBase ZCL listener (_decodeIlluminanceRaw linear-lux heuristic
// for other Tuya firmwares, raw < 5000 returned as-is) raced the driver's
// correct log conversion. Same diag: EF00 DP101=5 / DP102=3 (lux-like) were
// stolen as measure_battery 5% / 3% over the real ZCL battery 85-90%.
// Z2M and deCONZ expose this couple ZCL-only (illuminance + battery).
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

function fakeIlluminance() {
  const Cls = require('../../drivers/illuminance_sensor/device.js');
  const d = Object.create(Cls.prototype);
  const sets = [];
  d.log = () => {};
  d.error = () => {};
  d.hasCapability = () => true;
  d.safeSetCapabilityValue = async (cap, value) => { sets.push({ cap, value }); };
  return { d, sets };
}

describe('P3620 ZG-106Z illuminance 3011 + DP101 battery steal (#767)', () => {
  it('converts log-encoded measuredValue 3011 to 2 lux via clusterHandlers', async () => {
    const { d, sets } = fakeIlluminance();
    const handlers = d.clusterHandlers;
    assert.ok(handlers.illuminanceMeasurement, 'generic ZCL setup must be skipped for this driver');
    assert.ok(handlers.msIlluminanceMeasurement);
    handlers.illuminanceMeasurement.attributeReport.call(d, { measuredValue: 3011 });
    handlers.msIlluminanceMeasurement.attributeReport.call(d, { measuredValue: 33743 });
    handlers.illuminanceMeasurement.attributeReport.call(d, { measuredValue: 0 });
    assert.deepStrictEqual(sets, [
      { cap: 'measure_luminance', value: 2 },
      { cap: 'measure_luminance', value: 2367 },
      { cap: 'measure_luminance', value: 0 },
    ]);
  });

  it('keeps DP101 internal and DP102 as lux (never battery)', () => {
    const { d } = fakeIlluminance();
    assert.strictEqual(d.dpMappings[101].capability, null);
    assert.ok(d.dpMappings[101].internal);
    assert.strictEqual(d.dpMappings[102].capability, 'measure_luminance');
  });

  it('_handleCommonDP respects explicit internal DP mappings', async () => {
    const { UnifiedSensorBase } = require('../../lib/devices/UnifiedSensorBase');
    const d = Object.create(UnifiedSensorBase.prototype);
    const battery = [];
    const sets = [];
    d.log = () => {};
    d.hasCapability = () => true;
    d.getSetting = () => '';
    d.dpMappings = {
      101: { capability: null, internal: 'zg106z_dp101_undocumented' },
      102: { capability: 'measure_luminance', divisor: 1 },
    };
    d._handleBatteryDP = (dp, value) => { battery.push({ dp, value }); };
    d.safeSetCapabilityValue = async (cap, value) => { sets.push({ cap, value }); };
    d._applyLuxCalibration = (v) => v;
    await d._handleCommonDP(101, 5);
    assert.deepStrictEqual(battery, [], 'DP101 must not steal measure_battery');
    assert.deepStrictEqual(sets, [], 'DP101 internal must not write any capability');
    await d._handleCommonDP(102, 3);
    assert.deepStrictEqual(battery, [], 'DP102 mapped to lux must not steal measure_battery');
  });
});
