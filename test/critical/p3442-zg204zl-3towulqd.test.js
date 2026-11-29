'use strict';
/**
 * P3442 - HOBEIAN ZG-204ZL PIR (_TZE200_3towulqd and the Z2M ZG-204ZL TS0601 list) had no config and fell to
 * DEFAULT: DP1 read as presence_enum (Z2M trueFalse0 / ZHA converter x == 0: 0 = occupied -> inverted motion),
 * DP105 (illuminance interval on _TZE200_ firmware, ZHA tuya_motion.py) mapped to motion, and 60 s polling.
 */
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

describe('P3442 ZG-204ZL config', () => {
  it('resolves every Z2M ZG-204ZL TS0601 manufacturer and the model id to HOBEIAN_ZG204ZL', () => {
    const { getSensorConfig } = require('../../drivers/presence_sensor_radar/configs.js');
    for (const m of ['_TZE200_3towulqd', '_tze200_3TOWULQD', '_TZE200_s6hzw8g2', '_TZD200_gfng0whq']) {
      assert.strictEqual(getSensorConfig(m, 'TS0601').configName, 'HOBEIAN_ZG204ZL', m);
    }
    assert.strictEqual(getSensorConfig('HOBEIAN', 'ZG-204ZL').configName, 'HOBEIAN_ZG204ZL');
  });

  it('DP1 0 = motion, DP105 internal, battery/lux mapped, no polling', () => {
    const { getSensorConfig } = require('../../drivers/presence_sensor_radar/configs.js');
    const c = getSensorConfig('_TZE200_3towulqd', 'TS0601');
    assert.strictEqual(c.needsPolling, false);
    assert.deepStrictEqual(c.dpMap[1].enumMap, { 0: true, 1: false });
    assert.strictEqual(c.dpMap[105].cap, null);
    assert.strictEqual(c.dpMap[4].cap, 'measure_battery');
    assert.strictEqual(c.dpMap[12].cap, 'measure_luminance');
  });
});
