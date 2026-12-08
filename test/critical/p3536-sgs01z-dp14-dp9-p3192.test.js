'use strict';
// P3536 (diag 8e224a69, SGS01Z _TZE284_aao3yzhs): DP14 battery state must be
// recorded even when the P3021c guard skips it, so the P3192 workaround (ignore
// a bogus DP15 = 0 % while DP14 says "not low") can still fire; DP9 is the
// temperature_unit enum and must never be mapped to target_distance.
// Log values (7 Dec 2026, app v9.0.1677): DP15 = 81, DP14 = 2 (skipped by the
// guard), DP9 = 1 (skipped) + "[TUYA] [WARN] Device missing capability
// target_distance for DP 9 - skipping". P3192 did NOT trigger in this log
// (DP15 = 81, not 0); the fix is preventive. Humidity (DP3 18 % -> 97 %) is
// NOT covered here: its cause is not established.
// P3020: require('homey') resolves to the Homey CLI here; install the SDK-shaped
// stub before loading the driver class (see test/_support/homey-stub.js).
require('../_support/homey-stub');
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SoilSensorDevice = require('../../drivers/soil_sensor/device.js');
const SoilDpGuards = require('../../lib/sensors/SoilDpGuards');

function fakeSoilDevice(mfr) {
  const device = Object.create(SoilSensorDevice.prototype);
  device.__soilGuard = null;
  device._aaoBattState = undefined;
  device._capabilitySets = [];
  device.getSetting = (key) => (key === 'zb_manufacturer_name' ? mfr : undefined);
  device.getData = () => ({ manufacturerName: mfr });
  device.getStoreValue = () => undefined;
  device.setStoreValue = () => Promise.resolve();
  device.log = () => {};
  device.hasCapability = () => true;
  device.safeSetCapabilityValue = (cap, value) => {
    device._capabilitySets.push([cap, value]);
    return Promise.resolve();
  };
  return device;
}

// Mirror of the TuyaEF00Manager deviceOwnsDp predicate
// (lib/tuya/TuyaEF00Manager.js, "v5.5.226: Check device's dpMappings FIRST").
function deviceOwnsDp(dpMappings, dp) {
  const ownedMap = dpMappings[dp] || dpMappings[Number(dp)] || dpMappings[String(dp)];
  return !!(ownedMap && (
    ownedMap.capability
    || ownedMap.cap
    || ownedMap.internal
    || ownedMap.skip
    || ownedMap.setting
    || Object.prototype.hasOwnProperty.call(ownedMap, 'cap')
  ));
}

describe('P3536 SGS01Z DP14 recorded when P3021c skips it', () => {
  it('DP14 skipped by the guard still records _aaoBattState (aao variant only)', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs');
    // Simulate DP15 having reported recently, so the guard skips DP14.
    device.__soilGuard = SoilDpGuards.newState('_tze284_aao3yzhs');
    device.__soilGuard.lastDp15At = Date.now();
    assert.strictEqual(
      SoilDpGuards.guardAux(14, 2, device.__soilGuard).action, 'skip',
      'precondition: the P3021c guard must skip DP14 while DP15 is fresh',
    );
    device._handleDP(14, 2);
    assert.strictEqual(device._aaoBattState, 2);
    // measure_battery itself is untouched: DP15 % keeps winning (P3021c intent).
    assert.deepStrictEqual(device._capabilitySets, []);
  });

  it('DP14 skipped on a non-aao variant does not record _aaoBattState', () => {
    const device = fakeSoilDevice('_TZE284_oitavov2');
    device.__soilGuard = SoilDpGuards.newState('_tze284_oitavov2');
    device.__soilGuard.lastDp15At = Date.now();
    device._handleDP(14, 2);
    assert.strictEqual(device._aaoBattState, undefined);
  });

  it('P3192 then ignores DP15 = 0 only when DP14 said "not low"', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs');
    const t15 = device.dpMappings[15].transform;
    device._aaoBattState = 2;
    assert.strictEqual(t15.call(device, 0), null);
    assert.strictEqual(t15.call(device, 81), 81);
    device._aaoBattState = 0;
    assert.strictEqual(t15.call(device, 0), 0);
    device._aaoBattState = undefined;
    assert.strictEqual(t15.call(device, 0), 0);
  });

  it('DP14 transform still maps the enum tiers and records the state', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs');
    const t14 = device.dpMappings[14].transform;
    assert.strictEqual(t14.call(device, 2), 100);
    assert.strictEqual(device._aaoBattState, 2);
    assert.strictEqual(t14.call(device, 0), 10);
    assert.strictEqual(device._aaoBattState, 0);
  });
});

describe('P3536 SGS01Z DP9 declared as known temperature_unit auxiliary', () => {
  it('soil dpMappings owns DP9 as cap:null + internal, never target_distance', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs');
    assert.deepStrictEqual(device.dpMappings[9], { cap: null, internal: 'temperature_unit' });
    assert.ok(!device.sensorCapabilities.includes('target_distance'));
  });

  it('the generic TuyaEF00Manager path treats DP9 as driver-owned (no warning)', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs');
    assert.strictEqual(deviceOwnsDp(device.dpMappings, 9), true);
    // The generic table still maps DP9 -> target_distance, so without the
    // reservation above the "[TUYA] [WARN] Device missing capability
    // target_distance for DP 9" warning would fire (diag 8e224a69).
    const ef00 = fs.readFileSync(
      path.join(__dirname, '..', '..', 'lib', 'tuya', 'TuyaEF00Manager.js'), 'utf8',
    );
    assert.ok(/9:\s*'target_distance'/.test(ef00));
    assert.ok(ef00.includes('ownedMap.internal'));
  });

  it('DP9 through _handleDP is skipped by the guard without touching capabilities', () => {
    const device = fakeSoilDevice('_TZE284_aao3yzhs');
    device._handleDP(9, 1);
    assert.deepStrictEqual(device._capabilitySets, []);
  });
});
