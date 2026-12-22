'use strict';
// P3674 (GH#850): _TZE204_myd45weu | TS0601 (QT-07S / Z2M TS0601_soil) fixes:
//  1. Variant classification: _TZE204_myd45weu is TS0601_soil (DP3/DP5/DP9/DP14/DP15), not ZG-303Z.
//  2. Sleepy rejoin + init: SoilSensorDevice.onEndDeviceAnnounce() delegates to super (0xFFFE magic
//     packet + dataQuery + overlay onRejoin) and onNodeInit attaches TimeServer/overlay + magic packet.
//  3. DP14 battery_state enum guard: TuyaEF00Manager honors _shouldSkipBatteryForward so DP14=1
//     never emits a bogus batteryDP event while DP15 % is live.
//  4. ZclUnsupportedGuard: ZCL global interview responses (0x01/0x09/0x0B/0x16, clusterSpecific=false)
//     on 0x0004/0x0005/0x000A are not forwarded to UnknownCommandSink / Flows.

require('../_support/homey-stub');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const testApi = global.describe && global.it ? global : require('node:test');
const { describe, it } = testApi;

const ROOT = path.join(__dirname, '..', '..');
const SoilSensorDevice = require('../../drivers/soil_sensor/device.js');
const TuyaUnifiedDevice = require('../../lib/devices/TuyaUnifiedDevice');
const TuyaEF00Manager = require('../../lib/tuya/TuyaEF00Manager');
const SoilDpGuards = require('../../lib/sensors/SoilDpGuards');
const ZclUnsupportedGuard = require('../../lib/zigbee/ZclUnsupportedGuard');
const UnknownCommandSink = require('../../lib/zigbee/UnknownCommandSink');

function makeSoilDevice(mfr = '_TZE204_myd45weu', pid = 'TS0601') {
  const device = Object.create(SoilSensorDevice.prototype);
  device.__soilGuard = null;
  device._aaoBattState = undefined;
  device._capabilitySets = [];
  device._logs = [];
  device.driver = { id: 'soil_sensor' };
  device.homey = {};
  device.getSetting = (key) => {
    if (key === 'zb_manufacturer_name') { return mfr; }
    if (key === 'zb_product_id' || key === 'zb_model_id') { return pid; }
    return undefined;
  };
  device.getData = () => ({ manufacturerName: mfr, productId: pid });
  device.getStoreValue = () => undefined;
  device.setStoreValue = () => Promise.resolve();
  device.log = (...args) => { device._logs.push(args.join(' ')); };
  device.error = () => {};
  device.hasCapability = () => true;
  device.getCapabilityValue = () => null;
  device.safeSetCapabilityValue = (cap, value) => {
    device._capabilitySets.push([cap, value]);
    return Promise.resolve();
  };
  device._updateWaterAlarm = () => {};
  device._triggerMoistureFlows = () => {};
  device._triggerTemperatureFlows = () => {};
  return device;
}

describe('P3674 soil_sensor _TZE204_myd45weu (GH#850)', () => {
  it('does not misclassify _TZE204_myd45weu | TS0601 as ZG-303Z while keeping HOBEIAN ZG-303Z', () => {
    const myd204 = makeSoilDevice('_TZE204_myd45weu', 'TS0601');
    assert.strictEqual(myd204.isZG303ZVariant, false);

    const zg303 = makeSoilDevice('_TZE200_wqashyqo', 'TS0601');
    assert.strictEqual(zg303.isZG303ZVariant, true);

    const hobeian = makeSoilDevice('HOBEIAN', 'ZG-303Z');
    assert.strictEqual(hobeian.isZG303ZVariant, true);
  });

  it('decodes DP3 moisture, DP5 temperature, DP15 battery % and skips DP14 enum while DP15 is live', () => {
    const device = makeSoilDevice('_TZE204_myd45weu', 'TS0601');

    // Before DP15 reports, DP14 fallback is allowed
    assert.strictEqual(device._shouldSkipBatteryForward(14, 1), false);

    // DP3 soil moisture & DP5 temperature (1x C raw on TS0601_soil)
    device._handleDP(3, 42);
    device._handleDP(5, 21);
    assert.ok(
      device._capabilitySets.some(([cap, val]) => cap === 'measure_humidity.soil' && val === 42),
      'DP3 should set measure_humidity.soil = 42',
    );
    assert.ok(
      device._capabilitySets.some(([cap, val]) => cap === 'measure_temperature' && val === 21),
      'DP5 should set measure_temperature = 21',
    );

    // DP15 live -> guard skips DP14 enum and _shouldSkipBatteryForward returns true for DP14
    device.__soilGuard = SoilDpGuards.newState('_tze204_myd45weu');
    SoilDpGuards.guardAux(15, 50, device.__soilGuard);
    assert.strictEqual(device._shouldSkipBatteryForward(14, 1), true);
    assert.strictEqual(device._shouldSkipBatteryForward(15, 50), false);

    const beforeCount = device._capabilitySets.length;
    device._handleDP(14, 1);
    assert.strictEqual(device._capabilitySets.length, beforeCount, 'DP14 enum must not overwrite measure_battery when DP15 is live');
  });

  it('TuyaEF00Manager skips _forwardToBatteryManager for DP14 when _shouldSkipBatteryForward is true', async () => {
    const device = makeSoilDevice('_TZE204_myd45weu', 'TS0601');
    device.__soilGuard = SoilDpGuards.newState('_tze204_myd45weu');
    SoilDpGuards.guardAux(15, 50, device.__soilGuard);

    const mgr = Object.create(TuyaEF00Manager.prototype);
    mgr.device = device;
    mgr._log = () => {};
    mgr._error = () => {};
    mgr._isPresenceRadarBatteryForbiddenDp = () => false;
    mgr._isTrvSetpointDpNotBattery = () => false;

    const emitted = [];
    mgr.emit = (ev, payload) => {
      if (ev === 'batteryDP') { emitted.push(payload); }
      return true;
    };

    // Main processTuyaData path: DP14=1 must NOT emit batteryDP
    await mgr.handleDatapoint({ dp: 14, datatype: 4, data: Buffer.from([1]) });
    assert.strictEqual(emitted.length, 0, 'DP14=1 must not emit batteryDP when DP15 is live');

    // DP15=50 MUST still forward to batteryDP
    await mgr.handleDatapoint({ dp: 15, datatype: 2, data: Buffer.from([0, 0, 0, 50]) });
    assert.strictEqual(emitted.length, 1, 'DP15=50 must still emit batteryDP');
    assert.deepStrictEqual(emitted[0], { dpId: 15, value: 50 });
  });

  it('SoilSensorDevice.onEndDeviceAnnounce calls super.onEndDeviceAnnounce and requestAllDPs({ awake: true })', async () => {
    const device = makeSoilDevice('_TZE204_myd45weu', 'TS0601');
    const calls = [];
    const origSuper = TuyaUnifiedDevice.prototype.onEndDeviceAnnounce;
    TuyaUnifiedDevice.prototype.onEndDeviceAnnounce = async function mockSuperAnnounce() {
      calls.push('super');
    };
    device.requestAllDPs = async (opts) => {
      calls.push(['requestAllDPs', opts]);
    };

    try {
      await device.onEndDeviceAnnounce();
    } finally {
      TuyaUnifiedDevice.prototype.onEndDeviceAnnounce = origSuper;
    }

    assert.strictEqual(calls[0], 'super', 'super.onEndDeviceAnnounce() must run first');
    assert.deepStrictEqual(calls[1], ['requestAllDPs', { awake: true }]);

    // Source lock: onNodeInit attaches TuyaZigbeeProfileOverlay + sendTuyaMagicPacket
    const src = fs.readFileSync(path.join(ROOT, 'drivers', 'soil_sensor', 'device.js'), 'utf8');
    assert.ok(src.includes('TuyaZigbeeProfileOverlay'), 'onNodeInit must attach TuyaZigbeeProfileOverlay');
    assert.ok(src.includes('sendTuyaMagicPacket'), 'onNodeInit must invoke sendTuyaMagicPacket');
  });

  it('ZclUnsupportedGuard ignores ZCL global interview responses on 0x0004/0x0005/0x000A while recording 0xEF00', async () => {
    const recorded = [];
    const origRecord = UnknownCommandSink.record;
    UnknownCommandSink.record = (dev, evt) => {
      recorded.push(evt);
      return evt;
    };

    const fakeNode = {};
    const fakeDevice = makeSoilDevice('_TZE204_myd45weu', 'TS0601');
    const fakeCluster = {
      clusters: {},
      getCluster: (id) => ({ 4: { NAME: 'groups' }, 5: { NAME: 'scenes' }, 10: { NAME: 'time' }, 61184: { NAME: 'tuya' } }[id] || null),
      prototype: {},
    };
    function FakeEndpoint() {}
    FakeEndpoint.prototype.handleZCLFrame = async function throwUnavailable() {
      throw new Error('cluster_unavailable');
    };

    const prevInstalled = ZclUnsupportedGuard._state.installed;
    const prevCluster = ZclUnsupportedGuard._state.Cluster;
    const prevEndpoint = ZclUnsupportedGuard._state.Endpoint;
    ZclUnsupportedGuard._state.installed = false;
    ZclUnsupportedGuard.install({ Cluster: fakeCluster, Endpoint: FakeEndpoint });
    ZclUnsupportedGuard.linkDevice(fakeDevice, fakeNode);

    const fakeEp = { _node: fakeNode, _endpointId: 1 };
    try {
      // Global interview responses (clusterSpecific: false) on 0x0004, 0x0005, 0x000A -> filtered
      for (const [cid, cmdId] of [[0x0004, 0x0B], [0x0005, 0x16], [0x0005, 0x01], [0x0005, 0x09], [0x000A, 0x16], [0x000A, 0x0B]]) {
        await assert.rejects(
          FakeEndpoint.prototype.handleZCLFrame.call(fakeEp, cid, {
            cmdId,
            data: Buffer.from([0x11, 0x01]),
            frameControl: { clusterSpecific: false, directionToClient: true },
          }),
          /cluster_unavailable/,
        );
      }
      assert.strictEqual(recorded.length, 0, 'Global interview responses on 0x0004/0x0005/0x000A must not flood UnknownCommandSink');

      // Cluster-specific frame on 0x0005 and Tuya 0xEF00 frame -> still recorded
      await assert.rejects(
        FakeEndpoint.prototype.handleZCLFrame.call(fakeEp, 0x0005, {
          cmdId: 0x05,
          data: Buffer.from([0x01]),
          frameControl: { clusterSpecific: true, directionToClient: false },
        }),
        /cluster_unavailable/,
      );
      await assert.rejects(
        FakeEndpoint.prototype.handleZCLFrame.call(fakeEp, 0xEF00, {
          cmdId: 0x24,
          data: Buffer.alloc(0),
          frameControl: { directionToClient: true },
        }),
        /cluster_unavailable/,
      );
      assert.strictEqual(recorded.length, 2, 'Cluster-specific and 0xEF00 frames must still reach UnknownCommandSink');
    } finally {
      UnknownCommandSink.record = origRecord;
      ZclUnsupportedGuard._state.installed = prevInstalled;
      ZclUnsupportedGuard._state.Cluster = prevCluster;
      ZclUnsupportedGuard._state.Endpoint = prevEndpoint;
    }
  });
});
