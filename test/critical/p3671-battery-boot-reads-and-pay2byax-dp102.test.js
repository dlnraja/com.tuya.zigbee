'use strict';
// WHY(P3671): Complete remaining sleepy-battery boot/wake ZCL TX suppression for
// Bastien's Homey box (BaseUnifiedDevice detectPowerSource / detectBatteryType /
// logDeviceIdentity / Step 3g + UnifiedSensorBase hardcoded '5.11.139' & wake
// time-sync) AND fix _TZE200_pay2byax / ZG-102ZL DP102=60 illuminance_interval
// overwriting measure_luminance and measure_battery (forum #2360, diag 23607d1e).
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');

const BaseUnifiedDevice = require('../../lib/devices/BaseUnifiedDevice');
const { UnifiedSensorBase } = require('../../lib/devices/UnifiedSensorBase');
const TuyaUnifiedParser = require('../../lib/tuya/TuyaUnifiedParser');
const ContactSensorDevice = require('../../drivers/contact_sensor/device');
const ContactSensorZigbeeDevice = require('../../drivers/contact_sensor_zigbee/device');

function mkDevice(extra = {}) {
  const reads = [];
  const store = new Map();
  const battCalls = [];
  const device = Object.assign({
    _destroyed: false,
    mainsPowered: false,
    powerType: 'BATTERY',
    driver: {
      id: 'button_wireless_3',
      manifest: { id: 'button_wireless_3', class: 'button', energy: { batteries: ['CR2032'] } },
    },
    homey: {
      setTimeout: (fn) => { fn(); return {}; },
      clearTimeout: () => {},
      setInterval: () => ({}),
      clearInterval: () => {},
    },
    log: () => {},
    error: () => {},
    hasCapability: (c) => c === 'measure_battery' || c === 'alarm_contact' || c === 'measure_luminance',
    getSetting: (k) => {
      if (k === 'zb_manufacturer_name') {return '_TZ3000_vsxvaj9i';}
      if (k === 'zb_model_id') {return 'TS0043';}
      return null;
    },
    getSettings: () => ({ zb_manufacturer_name: '_TZ3000_vsxvaj9i', zb_model_id: 'TS0043' }),
    getData: () => ({ manufacturerName: '_TZ3000_vsxvaj9i', modelId: 'TS0043' }),
    getStore: () => ({}),
    getStoreValue: (k) => store.get(k),
    setStoreValue: async (k, v) => { store.set(k, v); },
    getName: () => 'Test Button',
    getCapabilities: () => ['measure_battery'],
    isFirstInit: () => false,
    _handleBatteryDP: (dp, val) => { battCalls.push({ dp, val }); },
    _parseValue: (v) => v,
    zclNode: {
      endpoints: {
        1: {
          clusters: {
            basic: {
              readAttributes: async (attrs) => { reads.push({ cluster: 'basic', attrs }); return { powerSource: 3 }; },
            },
            powerConfiguration: {
              readAttributes: async (attrs) => { reads.push({ cluster: 'powerConfiguration', attrs }); return { batteryVoltage: 30 }; },
            },
          },
        },
      },
    },
  }, extra);
  return { device, reads, store, battCalls };
}

describe('P3671 sleepy-battery boot/wake TX guards & pay2byax DP102 fix', () => {
  it('BaseUnifiedDevice.detectPowerSource skips ZCL powerSource read on sleepy device after first init', async () => {
    const sleepy = mkDevice();
    await BaseUnifiedDevice.prototype.detectPowerSource.call(sleepy.device);
    assert.strictEqual(sleepy.reads.length, 0);
    assert.strictEqual(sleepy.device.powerType, 'BATTERY');
    assert.strictEqual(sleepy.device.batteryType, 'CR2032');

    const first = mkDevice({ isFirstInit: () => true });
    first.device.detectBatteryType = async () => {};
    await BaseUnifiedDevice.prototype.detectPowerSource.call(first.device);
    assert.strictEqual(first.reads.length, 1);
    assert.strictEqual(first.reads[0].cluster, 'basic');
  });

  it('BaseUnifiedDevice.detectBatteryType skips ZCL batteryVoltage read on sleepy device after first init', async () => {
    const sleepy = mkDevice();
    await BaseUnifiedDevice.prototype.detectBatteryType.call(sleepy.device);
    assert.strictEqual(sleepy.reads.length, 0);
    assert.strictEqual(sleepy.device.batteryType, 'CR2032');

    const first = mkDevice({ isFirstInit: () => true });
    await BaseUnifiedDevice.prototype.detectBatteryType.call(first.device);
    assert.strictEqual(first.reads.length, 1);
    assert.strictEqual(first.reads[0].cluster, 'powerConfiguration');
  });

  it('BaseUnifiedDevice.logDeviceIdentity skips retried basic.readAttributes when mfr/model are known', async () => {
    const sleepy = mkDevice();
    await BaseUnifiedDevice.prototype.logDeviceIdentity.call(sleepy.device);
    assert.strictEqual(sleepy.reads.length, 0);
  });

  it('UnifiedSensorBase._shouldConfigureReportingSensor skips sleepy sensors and uses real app version on mains', () => {
    const sleepy = mkDevice();
    assert.strictEqual(UnifiedSensorBase.prototype._shouldConfigureReportingSensor.call(sleepy.device), false);

    const mains = mkDevice({
      mainsPowered: true,
      powerType: 'AC',
      driver: { id: 'presence_sensor_radar', manifest: { id: 'presence_sensor_radar', class: 'sensor' } },
      hasCapability: () => false,
      _getCurrentSensorAppVersion: UnifiedSensorBase.prototype._getCurrentSensorAppVersion,
    });
    const version = mains.device._getCurrentSensorAppVersion();
    assert.ok(typeof version === 'string' && version.length > 0 && version !== '5.11.139');
    mains.store.set('lastConfiguredVersion', version);
    assert.strictEqual(UnifiedSensorBase.prototype._shouldConfigureReportingSensor.call(mains.device), false);
    mains.store.set('lastConfiguredVersion', '5.11.139');
    assert.strictEqual(UnifiedSensorBase.prototype._shouldConfigureReportingSensor.call(mains.device), true);
  });

  it('UnifiedSensorBase._sendTimeSyncIfNeeded skips clockless sleepy contact sensor and runs on clocked sensor', () => {
    let directCalls = 0;
    const contact = mkDevice({
      driver: { id: 'contact_sensor', manifest: { id: 'contact_sensor', class: 'sensor', energy: { batteries: ['CR2032'] } } },
      getSetting: (k) => k === 'zb_manufacturer_name' ? '_TZE200_pay2byax' : k === 'zb_model_id' ? 'TS0601' : null,
      _sendDirectTimeSync: async () => { directCalls++; },
    });
    UnifiedSensorBase.prototype._sendTimeSyncIfNeeded.call(contact.device);
    assert.strictEqual(directCalls, 0);

    const zt08 = mkDevice({
      driver: { id: 'climate_sensor_zt08', manifest: { id: 'climate_sensor_zt08', class: 'sensor', energy: { batteries: ['AAA'] } } },
      _sendDirectTimeSync: async () => { directCalls++; },
    });
    UnifiedSensorBase.prototype._sendTimeSyncIfNeeded.call(zt08.device);
    assert.strictEqual(directCalls, 1);
  });

  it('contact_sensor and contact_sensor_zigbee own DP102 as internal illuminance_interval and block battery steal', async () => {
    for (const Cls of [ContactSensorDevice, ContactSensorZigbeeDevice]) {
      const getter = Object.getOwnPropertyDescriptor(Cls.prototype, 'dpMappings').get;
      const map = getter.call({});
      assert.strictEqual(map[102].capability, undefined);
      assert.strictEqual(map[102].internal, true);
      assert.strictEqual(map[102].type, 'illuminance_interval');

      const sensor = mkDevice({
        driver: { id: 'contact_sensor', manifest: { id: 'contact_sensor', class: 'sensor', energy: { batteries: ['CR2032'] } } },
        dpMappings: map,
      });
      await UnifiedSensorBase.prototype._handleCommonDP.call(sensor.device, 102, 60);
      assert.strictEqual(sensor.battCalls.length, 0);
    }
  });

  it('TuyaUnifiedParser blocks DP102 lux-fantem fallback on contact_sensor but keeps it on presence_sensor_radar', () => {
    const contactMap = TuyaUnifiedParser.getContextualDpMapping(102, '_TZE200_pay2byax', 'TS0601', 'contact_sensor');
    assert.strictEqual(contactMap, null);

    const contactZigbeeMap = TuyaUnifiedParser.getContextualDpMapping(102, '_TZE200_pay2byax', 'TS0601', 'contact_sensor_zigbee');
    assert.strictEqual(contactZigbeeMap, null);

    const radarMap = TuyaUnifiedParser.getContextualDpMapping(102, '_TZE200_unknown', 'TS0601', 'presence_sensor_radar');
    assert.ok(radarMap && radarMap.capability === 'measure_luminance' && radarMap.pattern === 'lux-fantem');
  });
});
