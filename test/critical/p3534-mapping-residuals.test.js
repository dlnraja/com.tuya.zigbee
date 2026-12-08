'use strict';
// P3534: residual mapping fixes for GH#683, GH#581, GH#693, GH#694, GH#632.
// These couples are present in master compose/app.json; the bugs were stale
// secondary data, a legacy humidity scaler, a missing mains marker, and
// missing P3200 survival-gate coverage.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..', '..');

test('P3534 GH#683: fingerprint DB for _TZE200_rhgsbacq matches the runtime ZG_204ZV config', () => {
  const DB = require(path.join(ROOT, 'lib', 'DeviceFingerprintDB.js'));
  const entry = DB.lookup('_TZE200_rhgsbacq', 'TS0601');
  assert.ok(entry, 'entry must exist');
  assert.strictEqual(entry.driver, 'presence_sensor_radar');
  assert.strictEqual(entry.dpProfile, 'ZG_204ZV_MULTISENSOR');
  assert.deepStrictEqual(entry.dp, {
    1: 'alarm_motion',
    101: 'measure_humidity',
    106: 'measure_luminance',
    110: 'measure_battery',
    111: 'measure_temperature',
  });
});

test('P3534 GH#581: x10 humidity firmware scales correctly', () => {
  const { scaleZclHumidity } = require(path.join(ROOT, 'lib', 'helpers', 'ZclHumidityScale.js'));
  assert.strictEqual(scaleZclHumidity(427, '_TZ3000_yupc0pb7'), 42.7);
  assert.strictEqual(scaleZclHumidity(4500, '_TZ3000_other'), 45);
  const lcd = fs.readFileSync(path.join(ROOT, 'drivers', 'sensor_climate_lcdtemphumidsensor', 'device.js'), 'utf8');
  assert.ok(lcd.includes("scaleZclHumidity(value, require('../../lib/helpers/ZclHumidityScale').mfrOf(this))"),
    'LCD ZCL humidity listener must use the shared scaler, not /100 + threshold');
});

test('P3534 GH#693: _TZE204_vw5ufrvc is treated as mains-powered CO2', () => {
  const { isMainsCo2Mfr } = require(path.join(ROOT, 'lib', 'helpers', 'batteryPowerSource.js'));
  assert.strictEqual(isMainsCo2Mfr('_TZE204_vw5ufrvc'), true);
  assert.strictEqual(isMainsCo2Mfr('_TZE200_8ygsuhe1'), true, 'existing mains marker must stay');
  assert.strictEqual(isMainsCo2Mfr('_TZE200_unknown'), false);
});

test('P3534 GH#694/GH#632: reported couples are covered by the P3200 survival gate', () => {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'leads', 'reported-couples.json'), 'utf8'));
  for (const [m, p] of [['_TZE284_agcxaw3f', 'TS0601'], ['_TZE284_ltwbm23f', 'TS0601']]) {
    assert.ok(data.couples.some((c) => c.mfr === m && c.pid === p), `${m}|${p} must be in reported-couples.json`);
  }
});
