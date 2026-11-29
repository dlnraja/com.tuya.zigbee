'use strict';

/**
 * P3432b Gate:
 * - TuyaBoundCluster single-DP decode ({dp, datatype, data}) + reporting/response aliases + super.handleFrame dispatch
 * - TuyaEF00Manager passive mode binds TuyaBoundCluster & defers to driver-owned dpMappings
 * - UnifiedSensorBase enforces noIasMotion (deCONZ#8573) & parses 5-byte/0x05/0x06 raw EF00 frames
 * - presence_sensor_radar skips boot settings storm on sleepy battery radars & clamps TX to dpMap min/max
 * - _TZE2841000000_nt4pquef (#2284) covered in QuirkRegistry, soil-sensor-couples-ssot.json & Device Finder
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');

describe('P3432b BoundCluster single-DP, passive bind, noIasMotion & _TZE2841000000_nt4pquef SSOT', () => {
  it('TuyaEF00Manager passive mode binds TuyaBoundCluster and delivers single-DP reporting/response frames without _generic clobber', async () => {
    const TuyaEF00Manager = require(path.join(ROOT, 'lib/tuya/TuyaEF00Manager'));
    const boundCalls = [];
    const emittedDps = [];
    const fakeEndpoint = {
      clusters: { basic: {} },
      bind(name, impl) {
        if (impl && typeof impl === 'object') {
          boundCalls.push({ name, impl });
          return;
        }
        return Promise.resolve();
      },
      on() {},
    };
    const fakeDevice = {
      getName: () => 'HOBEIAN ZG-204ZK',
      getData: () => ({ id: 'zg204zk-p3432b', manufacturerName: 'HOBEIAN', productId: 'ZG-204ZK' }),
      getSetting: (k) => k === 'zb_manufacturer_name' ? 'HOBEIAN' : k === 'zb_model_id' ? 'ZG-204ZK' : undefined,
      getSettings: () => ({ zb_manufacturer_name: 'HOBEIAN', zb_model_id: 'ZG-204ZK' }),
      getStoreValue: () => null,
      setStoreValue: () => Promise.resolve(),
      hasCapability: () => true,
      addCapability: () => Promise.resolve(),
      log: () => {},
      error: () => {},
      dpMappings: {
        1: { cap: 'alarm_motion', type: 'presence_bool' },
        4: { cap: 'measure_luminance.distance', setting: 'static_detection_distance', divisor: 100, min: 0, max: 5 },
        121: { cap: 'measure_battery', divisor: 1 },
      },
      _getRadarConfig: () => ({ configName: 'HOBEIAN_ZG204ZK', useTuyaDP: true, battery: true, noIasMotion: true }),
      zclNode: { endpoints: { 1: fakeEndpoint } },
    };

    const mgr = new TuyaEF00Manager(fakeDevice);
    mgr.on('dpReport', (d) => emittedDps.push(d));
    const ok = await mgr.initialize(fakeDevice.zclNode);
    assert.equal(ok, true);
    assert.equal(mgr.passiveMode, true);
    assert.ok(boundCalls.length >= 1, 'TuyaBoundCluster must bind in passive mode');
    assert.deepEqual(mgr.dpMappings, {}, 'driver-owned dpMappings must not fall back to _generic');

    const boundImpl = boundCalls[0].impl;
    assert.equal(typeof boundImpl.reporting, 'function');
    assert.equal(typeof boundImpl.response, 'function');
    assert.equal(typeof boundImpl.reportingConfiguration, 'function');

    boundImpl.reporting({ status: 0, transid: 1, dp: 1, datatype: 1, length: 1, data: Buffer.from([1]) });
    boundImpl.response({ status: 0, transid: 2, dp: 4, datatype: 2, length: 4, data: Buffer.from([0, 0, 0, 250]) });
    boundImpl.reporting({ status: 0, transid: 3, dp: 121, datatype: 2, length: 4, data: Buffer.from([0, 0, 0, 88]) });

    assert.ok(emittedDps.some((e) => e.dpId === 1 && e.value === true), 'reporting DP1 must emit dpReport');
    assert.ok(emittedDps.some((e) => e.dpId === 4 && e.value === 250), 'response DP4 must emit dpReport');
    assert.ok(emittedDps.some((e) => e.dpId === 121 && e.value === 88), 'reporting DP121 must emit dpReport');
  });

  it('UnifiedSensorBase enforces noIasMotion and parses 5-byte/0x05/0x06 raw EF00 frames', () => {
    const src = fs.readFileSync(path.join(ROOT, 'lib/devices/UnifiedSensorBase.js'), 'utf8');
    assert.match(src, /radarCfgIas\?\.noIasMotion === true/);
    assert.match(src, /radarCfgZcl\?\.noIasMotion === true/);
    assert.match(src, /effCmdId === 0x05 \|\| effCmdId === 0x06/);
  });

  it('presence_sensor_radar skips boot settings storm on sleepy battery radars, clamps TX min/max, and refreshes on announce', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers/presence_sensor_radar/device.js'), 'utf8');
    assert.match(src, /cfg\.battery === true && !this\.mainsPowered && \(reason === 'boot'/);
    assert.match(src, /typeof mapping\.max === 'number' && value > mapping\.max/);
    assert.match(src, /this\._sendSleepyHobeianMagicOnce\(this\.zclNode\)/);
  });

  it('_TZE2841000000_nt4pquef (#2284) is wired in QuirkRegistry, soil-sensor-couples-ssot.json, and Device Finder', () => {
    const quirkSrc = fs.readFileSync(path.join(ROOT, 'lib/helpers/ManufacturerDeviceQuirkRegistry.js'), 'utf8');
    assert.ok(quirkSrc.includes("'_TZE2841000000_nt4pquef'"));

    const ssot = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/architecture/soil-sensor-couples-ssot.json'), 'utf8'));
    assert.ok(ssot.verifiedCouples.some((c) => c.mfr === '_TZE2841000000_nt4pquef' && c.pid === 'TS0601'));

    const collect = require(path.join(ROOT, '.github/scripts/device-finder-collect'));
    const soilEntry = collect(path.join(ROOT, 'drivers')).find((d) => d.id === 'soil_sensor');
    assert.ok(soilEntry && soilEntry.mfrs.includes('_TZE2841000000_nt4pquef'));
  });
});
