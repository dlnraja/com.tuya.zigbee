'use strict';
/**
 * P3447 - port of P3423 (issue #588) device compat to this branch: the Z2M/ZHC couples
 * _TZE204_zajeikkt|TS0601 (SP107E LED music controller) and _TZE20C_ycab9txf|TS0601 (Novato ZAS-01P siren)
 * live on their exact drivers, once each. _TZE284_xr5yfele (wall_thermostat) followed in P3471 with its DP16/DP50 core map.
 */
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const owners = (mfr) => fs.readdirSync(path.join(ROOT, 'drivers')).filter((id) => {
  try {
    const z = JSON.parse(fs.readFileSync(path.join(ROOT, 'drivers', id, 'driver.compose.json'), 'utf8')).zigbee || {};
    return (z.manufacturerName || []).includes(mfr) && (z.productId || []).includes('TS0601');
  } catch (_e) { return false; }
});

describe('P3447 #588 couples on their exact drivers', () => {
  it('SP107E _TZE204_zajeikkt sits on led_controller_rgb only', () => {
    assert.deepStrictEqual(owners('_TZE204_zajeikkt'), ['led_controller_rgb']);
  });
  it('Novato ZAS-01P _TZE20C_ycab9txf sits on siren only', () => {
    assert.deepStrictEqual(owners('_TZE20C_ycab9txf'), ['siren']);
  });
});
