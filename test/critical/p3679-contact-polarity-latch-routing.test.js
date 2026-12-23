'use strict';

// P3679 (diag 23607d1e / forum #2360, _TZE200_pay2byax):
// Verify alarm_contact and alarm_water route through driver setCapabilityValue overrides
// (polarity, ContactSourceLatch, debounce) instead of bypassing them via safeSetCapabilityValue.
// Dual-runner: Mocha + node --test. Pure Latin-1, zero IEEE.

require('../_support/homey-stub');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const hasLatch = fs.existsSync(path.join(ROOT, 'lib/sensors/ContactSourceLatch.js'));

function hasNodeTest() { return typeof global.describe !== 'function'; }

function makeContactInstance(ContactSensorDevice, sdkWrites) {
  const inst = Object.create(ContactSensorDevice.prototype);
  inst._destroyed = false;
  inst._invertContact = true;
  inst._userExplicitInvert = false;
  inst._invertedByDefault = true;
  inst._isProblematicSensor = false;
  inst._debounceMs = 0;
  inst._iasOriginatedAlarm = false;
  inst.__capSetDepth = 0;
  inst._contactState = { lastValue: null, confirmedValue: null, lastChangeTime: 0, iasMessageCount: 0, timer: null };
  inst.log = function () {};
  inst.error = function () {};
  inst.hasCapability = function (cap) { return cap === 'alarm_contact'; };
  inst.getStoreValue = function () { return undefined; };
  inst.setStoreValue = async function () {};
  // TuyaZigbeeDevice.prototype.setCapabilityValue delegates to this.safeSetCapabilityValue (depth=1).
  // Recording here verifies the full chain ran: Driver.setCapabilityValue -> TuyaZigbeeDevice -> safeSetCapabilityValue.
  inst.safeSetCapabilityValue = async function (cap, val) {
    sdkWrites.push([cap, val]);
    return true;
  };
  return inst;
}

function runSuite(describeFn, itFn) {
  describeFn('P3679 contact/water setCapabilityValue routing (diag 23607d1e)', function () {
    itFn('DP1=false routes through ContactSensorDevice override and resolves CLOSED (false)', async function () {
      const ContactSensorDevice = require('../../drivers/contact_sensor/device');
      const sdkWrites = [];
      const inst = makeContactInstance(ContactSensorDevice, sdkWrites);
      const transformed = inst.dpMappings[1].transform(false);
      assert.strictEqual(transformed, true);
      await inst._setAlarmOrSafeCapability('alarm_contact', transformed);
      assert.deepStrictEqual(sdkWrites, [['alarm_contact', false]]);
      assert.strictEqual(inst.__capSetDepth, 0);
      if (hasLatch) {
        assert.strictEqual(inst._contactLatch.owner, 'dp');
        assert.strictEqual(inst._contactLatch.value, false);
      }
    });

    itFn('IASZoneEnhanced sets/resets _iasOriginatedAlarm and avoids double-inversion / latch flip', async function () {
      const ContactSensorDevice = require('../../drivers/contact_sensor/device');
      const IASZoneEnhanced = require('../../lib/managers/IASZoneEnhanced');
      const sdkWrites = [];
      const seenIasFlags = [];
      const inst = makeContactInstance(ContactSensorDevice, sdkWrites);
      const origDriverSet = ContactSensorDevice.prototype.setCapabilityValue;
      inst.setCapabilityValue = async function (cap, val) {
        seenIasFlags.push(this._iasOriginatedAlarm);
        return origDriverSet.call(this, cap, val);
      };
      const mgr = Object.create(IASZoneEnhanced.prototype);
      mgr.device = inst;
      await mgr._updateCapabilitiesFromStatus({ alarm1: false });
      assert.strictEqual(seenIasFlags[0], true);
      assert.strictEqual(inst._iasOriginatedAlarm, false);
      assert.deepStrictEqual(sdkWrites, [['alarm_contact', false]]);

      // Now DP1=true (OPEN): transform(true)=false -> _invertContact -> true
      inst.setCapabilityValue = origDriverSet;
      const openVal = inst.dpMappings[1].transform(true);
      assert.strictEqual(openVal, false);
      await inst._setAlarmOrSafeCapability('alarm_contact', openVal);
      assert.strictEqual(sdkWrites[sdkWrites.length - 1][1], true);

      // Contradicting IAS alarm1=false after DP1=true: latch rejects flip on branches with ContactSourceLatch
      const countBefore = sdkWrites.length;
      await mgr._updateCapabilitiesFromStatus({ alarm1: false });
      assert.strictEqual(inst._iasOriginatedAlarm, false);
      assert.strictEqual(inst.__capSetDepth, 0);
      if (hasLatch) {
        assert.strictEqual(sdkWrites.length, countBefore);
        assert.strictEqual(sdkWrites[sdkWrites.length - 1][1], true);
      }
    });

    itFn('WaterLeakSensorDevice routes DP vs IAS through setCapabilityValue without double-inversion', async function () {
      const UnifiedSensorBase = require('../../lib/devices/UnifiedSensorBase');
      const WaterLeakSensorDevice = require('../../drivers/water_leak_sensor/device');
      const IASZoneEnhanced = require('../../lib/managers/IASZoneEnhanced');
      const sdkWrites = [];
      const inst = Object.create(WaterLeakSensorDevice.prototype);
      inst._invertAlarm = true;
      inst._iasOriginatedWaterAlarm = false;
      inst.__capSetDepth = 0;
      inst.log = function () {};
      inst.hasCapability = function (cap) { return cap === 'alarm_water'; };
      inst.safeSetCapabilityValue = async function (cap, val) {
        sdkWrites.push([cap, val]);
        return true;
      };
      // DP path: false -> inverted to true via WaterLeakSensorDevice.setCapabilityValue
      await UnifiedSensorBase.prototype._setAlarmOrSafeCapability.call(inst, 'alarm_water', false);
      assert.deepStrictEqual(sdkWrites, [['alarm_water', true]]);

      // IAS path: _iasOriginatedWaterAlarm=true -> NOT inverted (stays false)
      const mgr = Object.create(IASZoneEnhanced.prototype);
      mgr.device = inst;
      await mgr._updateCapabilitiesFromStatus({ alarm1: false });
      assert.strictEqual(inst._iasOriginatedWaterAlarm, false);
      assert.strictEqual(inst.__capSetDepth, 0);
      assert.deepStrictEqual(sdkWrites, [['alarm_water', true], ['alarm_water', false]]);
    });

    itFn('IASAlarmFallback routes alarm_contact via setCapabilityValue and alarm_motion via safeSetCapabilityValue', async function () {
      const IASAlarmFallback = require('../../lib/IASAlarmFallback');
      const calls = [];
      const seenFlag = [];
      const contactDev = {
        driver: { id: 'contact_sensor' },
        _iasOriginatedAlarm: false,
        log: function () {},
        hasCapability: function (cap) { return cap === 'alarm_contact'; },
        setCapabilityValue: async function (cap, val) {
          seenFlag.push(this._iasOriginatedAlarm);
          calls.push(['set', cap, val]);
          this._iasOriginatedAlarm = false;
        },
        safeSetCapabilityValue: async function (cap, val) {
          calls.push(['safe', cap, val]);
        },
      };
      const fbContact = Object.create(IASAlarmFallback.prototype);
      fbContact.device = contactDev;
      fbContact._handleZoneStatus(0);
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(seenFlag[0], true);
      assert.strictEqual(contactDev._iasOriginatedAlarm, false);
      assert.deepStrictEqual(calls, [['set', 'alarm_contact', false]]);

      const motionCalls = [];
      const motionDev = {
        driver: { id: 'motion_sensor' },
        log: function () {},
        hasCapability: function (cap) { return cap === 'alarm_motion'; },
        setCapabilityValue: async function (cap, val) { motionCalls.push(['set', cap, val]); },
        safeSetCapabilityValue: async function (cap, val) { motionCalls.push(['safe', cap, val]); },
      };
      const fbMotion = Object.create(IASAlarmFallback.prototype);
      fbMotion.device = motionDev;
      fbMotion._handleZoneStatus(1);
      await new Promise((r) => setTimeout(r, 10));
      assert.deepStrictEqual(motionCalls, [['safe', 'alarm_motion', true]]);
    });

    itFn('non-alarm capabilities remain on safeSetCapabilityValue (zero extra override overhead)', async function () {
      const UnifiedSensorBase = require('../../lib/devices/UnifiedSensorBase');
      const calls = [];
      const dev = {
        setCapabilityValue: async function (cap, val) { calls.push(['set', cap, val]); },
        safeSetCapabilityValue: async function (cap, val) { calls.push(['safe', cap, val]); },
      };
      await UnifiedSensorBase.prototype._setAlarmOrSafeCapability.call(dev, 'measure_luminance', 1022);
      assert.deepStrictEqual(calls, [['safe', 'measure_luminance', 1022]]);
    });
  });
}

if (hasNodeTest()) {
  const nt = require('node:test');
  runSuite(nt.describe, nt.it);
} else {
  runSuite(global.describe, global.it);
}
