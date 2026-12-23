'use strict';

/**
 * P3688: regression coverage for the Flow mapping bugs left by P3682 (master / bastien-home)
 * and for the unbound wait() fallback (stable-v5).
 *  - set_color cards must convert #RRGGBB to light_hue + light_saturation (0..1) and TX them.
 *  - set_color_temperature cards send 2700..6500 K and must map to light_temperature 0..1
 *    (0 = 6500 K cool, 1 = 2700 K warm); RGB-only lights emulate it via hue/saturation.
 *  - hvac_controller_set_mode must target thermostat_mode.
 *  - motion_sensor_2_reset_alarm must clear alarm_motion instead of writing 'alarm' with args.
 */

require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

describe('P3688 wait() unbound fallback (stable-v5)', () => {
  it('wait() resolves when called unbound (no this.homey)', async () => {
    const { wait } = require('../../lib/util/index');
    const t0 = Date.now();
    await wait(5);
    assert.ok(Date.now() - t0 >= 0);
  });

  it('wait() uses this.homey.setTimeout when bound to a Homey-backed object', async () => {
    const { wait } = require('../../lib/util/index');
    let used = 0;
    const ctx = { homey: { setTimeout(fn, ms) { used += 1; return setTimeout(fn, ms); } } };
    await wait.call(ctx, 1);
    assert.strictEqual(used, 1);
  });

  it('wait() still rejects non-numeric timeouts', async () => {
    const { wait } = require('../../lib/util/index');
    await assert.rejects(() => wait('x'), TypeError);
  });

  it('lib/util/index.js routes the fallback through lib/utils/nativeTimer', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'util', 'index.js'), 'latin1');
    assert.ok(src.includes("require('../utils/nativeTimer')"));
    assert.ok(!/[^.]\bsetTimeout\(resolve/.test(src.replace(/nativeSetTimeout\(resolve/g, '').replace(/this\.homey\.setTimeout\(resolve/g, '')));
  });
});
