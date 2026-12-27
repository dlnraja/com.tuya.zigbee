'use strict';

/**
 * P3711 (forum #2381): HOBEIAN ZG-302ZM-1CH / ZG-302ZL (TS0601 / _TZE200_khzbklyh)
 * Device advertises EP1 input clusters [0, 3, 4, 5, 6, 10, 32, 1280] without 61184.
 * Verify multi-layer RX/TX in motion_sensor_switch (ZCL IAS Zone 1280, Occupancy 1030,
 * raw 0x0500 frame, EF00 DP101) and presence_sensor_radar HOBEIAN_ZG302ZL fallbacks.
 */

const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');

const isMocha = typeof global.describe === 'function' && typeof global.it === 'function';
const runner = isMocha
  ? { describe: global.describe, it: global.it }
  : (() => {
    const nt = require('node:test');
    return { describe: nt.describe, it: nt.it };
  })();

function loadMotionSwitchClass() {
  const devPath = path.join(ROOT, 'drivers', 'motion_sensor_switch', 'device.js');
  const origLoad = Module._load;
  const fakeBase = class FakeBase {};
  Module._load = function patchedLoad(request) {
    if (request === '../../lib/devices/UnifiedSwitchBase') { return fakeBase; }
    if (request === '../../lib/mixins/VirtualButtonMixin') { return (B) => B; }
    if (request === '../../lib/mixins/PhysicalButtonMixin') { return (B) => B; }
    if (request === '../../lib/mixins/SonoffEwelinkMixin') {
      return { setupSonoffEwelink: async () => {}, handleSonoffEwlSettings: async () => {} };
    }
    if (request === '../../lib/utils/SleepyDeviceInit') {
      return { fireAndForget: async () => null, ZCL_TIMEOUT_MS: 5000 };
    }
    return origLoad.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve(devPath)];
    return require(devPath);
  } finally {
    Module._load = origLoad;
  }
}

runner.describe('P3711 HOBEIAN ZG-302ZM-1CH (_TZE200_khzbklyh) motion_sensor_switch + radar fallback', () => {
  runner.it('motion_sensor_switch manifest supports ZCL [0,6] pairing without mandatory 61184', () => {
    const compose = JSON.parse(fs.readFileSync(
      path.join(ROOT, 'drivers', 'motion_sensor_switch', 'driver.compose.json'), 'utf8'));
    const ep1 = compose.zigbee && compose.zigbee.endpoints && compose.zigbee.endpoints['1'] && compose.zigbee.endpoints['1'].clusters;
    assert.ok(Array.isArray(ep1) && ep1.includes(0) && ep1.includes(6), 'EP1 must include 0 and 6');
    assert.ok(!ep1.includes(61184), 'EP1 must not require 61184');
    assert.ok((compose.zigbee.productId || []).includes('TS0601'), 'productId must include TS0601');
    assert.ok((compose.capabilities || []).includes('onoff'), 'must declare onoff');
    assert.ok((compose.capabilities || []).includes('alarm_motion'), 'must declare alarm_motion');
  });

  runner.it('motion_sensor_switch device wires IAS Zone (1280), Occupancy (1030), raw 0x0500, and DP101', () => {
    const devPath = path.join(ROOT, 'drivers', 'motion_sensor_switch', 'device.js');
    const src = fs.readFileSync(devPath, 'utf8');
    assert.ok(src.includes("101: { capability: 'alarm_motion', type: 'bool' }"), 'DP101 must map to alarm_motion');
    assert.ok(src.includes('_setupMotionIasFallback'), 'must define _setupMotionIasFallback');
    assert.ok(!src.includes('this.' + 'setCapabilityValue('), 'P3711 must only use safeSetCapabilityValue');

    const DeviceClass = loadMotionSwitchClass();
    const proto = DeviceClass.prototype;
    const events = [];
    const attrs = {};
    let enrollSent = 0;
    let bindCount = 0;

    const iasCl = {
      bind: async () => { bindCount++; },
      zoneEnrollResponse: async () => { enrollSent++; },
      on: (ev, fn) => { attrs[ev] = fn; }
    };
    const occCl = {
      bind: async () => { bindCount++; },
      on: (ev, fn) => { attrs['occ:' + ev] = fn; }
    };
    const ep1 = {
      clusters: { iasZone: iasCl, occupancySensing: occCl },
      handleFrame: () => 'orig'
    };

    const fakeDev = {
      _motionIasWired: false,
      hasCapability: (c) => c === 'alarm_motion',
      safeSetCapabilityValue: async (cap, val, meta) => { events.push({ cap, val, src: meta && meta.source }); },
      _applyMotionState: proto._applyMotionState,
      _setupMotionIasFallback: proto._setupMotionIasFallback
    };

    fakeDev._setupMotionIasFallback({ endpoints: { 1: ep1 } });
    assert.ok(bindCount >= 2, 'must bind iasZone and occupancySensing');
    assert.strictEqual(enrollSent, 1, 'must send initial zoneEnrollResponse');

    iasCl.onZoneStatusChangeNotification({ zoneStatus: { alarm1: true } });
    assert.deepStrictEqual(events[events.length - 1], { cap: 'alarm_motion', val: true, src: 'iasZone' });

    attrs['attr.zoneStatus'](0);
    assert.deepStrictEqual(events[events.length - 1], { cap: 'alarm_motion', val: false, src: 'iasZone_attr' });

    attrs['occ:attr.occupancy']({ occupied: true });
    assert.deepStrictEqual(events[events.length - 1], { cap: 'alarm_motion', val: true, src: 'occupancy' });

    ep1.handleFrame(1280, Buffer.from([0x19, 0x01, 0x00, 0x01, 0x00]), {});
    assert.deepStrictEqual(events[events.length - 1], { cap: 'alarm_motion', val: true, src: 'iasZone_raw' });
    ep1.handleFrame(1280, Buffer.from([0x19, 0x02, 0x00, 0x00, 0x00]), {});
    assert.deepStrictEqual(events[events.length - 1], { cap: 'alarm_motion', val: false, src: 'iasZone_raw' });
  });

  runner.it('presence_sensor_radar HOBEIAN_ZG302ZL enables IAS Zone and ZCL onOff fallback', () => {
    const { getSensorConfig } = require(path.join(ROOT, 'drivers', 'presence_sensor_radar', 'configs'));
    const cfg = getSensorConfig('_TZE200_khzbklyh', 'TS0601');
    assert.strictEqual(cfg.configName, 'HOBEIAN_ZG302ZL');
    assert.strictEqual(cfg.useIasZone, true);
    assert.strictEqual(cfg.noIasMotion, false);
    assert.strictEqual(cfg.hasRelay, true);
    assert.strictEqual(cfg.dpMap[101].cap, 'alarm_motion');
    assert.strictEqual(cfg.dpMap[1].cap, 'onoff');

    const radarSrc = fs.readFileSync(
      path.join(ROOT, 'drivers', 'presence_sensor_radar', 'device.js'), 'utf8');
    assert.ok(radarSrc.includes("cfg.configName === 'HOBEIAN_ZG302ZL'"), 'radar must wire IAS Zone for HOBEIAN_ZG302ZL');
    assert.ok(radarSrc.includes('onOffCl.setOn') && radarSrc.includes('onOffCl.setOff'), 'radar must fall back to ZCL onOff');
  });

  runner.it('SSOT couple-sources verifies _tze200_khzbklyh|TS0601 on master', () => {
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    if (app.id !== 'com.dlnraja.tuya.zigbee') { return; }
    const ssotPath = path.join(ROOT, 'data', 'ssot', 'couple-sources.json');
    if (!fs.existsSync(ssotPath)) { return; }
    const ssot = JSON.parse(fs.readFileSync(ssotPath, 'utf8'));
    const entry = ssot.couples && ssot.couples['_tze200_khzbklyh|TS0601'];
    assert.ok(entry, 'couple-sources must have _tze200_khzbklyh|TS0601');
    assert.strictEqual(entry.status, 'verified');
    assert.ok((entry.sources || []).some((s) => s.external === true && (s.refs || []).some((u) => u.includes('hobeian.ts'))));
  });
});
