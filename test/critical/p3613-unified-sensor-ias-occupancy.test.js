'use strict';
// P3613: Verify UnifiedSensorBase HYBRID hardening:
// 1. SDK3 iasCluster.onZoneStatusChangeNotification callback wiring (preserves existing cb, avoids double-wrap)
// 2. ZCL occupancySensing transform handles zigbee-clusters Bitmap objects ({ occupied }, .get('occupied'), { value }, { bitmap })
// 3. P3618 rewired the UDH require to the real lib/UniversalDataHandler (P3604 guard kept as safety net)
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function loadSource() {
  return fs.readFileSync(path.join(ROOT, 'lib', 'devices', 'UnifiedSensorBase.js'), 'utf8');
}

function buildZoneNotifyWirer(src) {
  const startMark = 'if (!this._iasZoneListenersReady && !iasCluster._p3613ZoneNotifyWired)';
  const start = src.indexOf(startMark);
  assert.ok(start >= 0, 'P3613 onZoneStatusChangeNotification block not found');
  const endMark = "this.log('[IAS] [OK] IAS Zone listeners active";
  const end = src.indexOf(endMark, start);
  assert.ok(end > start, 'End marker not found after P3613 block');
  const block = src.slice(start, end);
  return new Function('iasCluster', 'boundedJson', block);
}

function buildOccupancyTransform(src) {
  const startMark = "['occupancySensing', 'msOccupancySensing'],";
  const idx = src.indexOf(startMark);
  assert.ok(idx >= 0, 'occupancySensing block not found');
  const fnStart = src.indexOf('(value) => {', idx);
  const fnEnd = src.indexOf(",\n        'occupancy'", fnStart);
  assert.ok(fnStart > idx && fnEnd > fnStart, 'occupancySensing transform boundaries not found');
  const fnCode = src.slice(fnStart, fnEnd).trim().replace(/^\(value\)\s*=>/, 'function (value)');
  const factory = new Function(`return (${fnCode});`);
  return factory();
}

describe('P3613 UnifiedSensorBase HYBRID IAS callback & occupancySensing Bitmap coercion', () => {
  it('wires SDK3 iasCluster.onZoneStatusChangeNotification and forwards zoneStatus to _handleIASZoneStatus', () => {
    const src = loadSource();
    const wireFn = buildZoneNotifyWirer(src);
    const seen = [];
    const logs = [];
    const dev = {
      _iasZoneListenersReady: false,
      _protocolStats: { iasZone: { received: 0, lastTime: null } },
      log: (...a) => logs.push(a.join(' ')),
      _handleIASZoneStatus: (s) => seen.push(s),
    };
    const iasCluster = {};
    wireFn.call(dev, iasCluster, JSON.stringify);

    assert.strictEqual(typeof iasCluster.onZoneStatusChangeNotification, 'function');
    iasCluster.onZoneStatusChangeNotification({ zoneStatus: { alarm1: true } });
    assert.strictEqual(dev._protocolStats.iasZone.received, 1);
    assert.ok(dev._protocolStats.iasZone.lastTime > 0);
    assert.deepStrictEqual(seen, [{ alarm1: true }]);
    assert.ok(logs.some((l) => l.includes('(SDK3 cb)')));
  });

  it('chains existing onZoneStatusChangeNotification and skips re-wrapping when already wired', () => {
    const src = loadSource();
    const wireFn = buildZoneNotifyWirer(src);
    let prevCalls = 0;
    let iasCalls = 0;
    const iasCluster = {
      onZoneStatusChangeNotification: () => { prevCalls++; },
    };
    const dev = {
      _iasZoneListenersReady: false,
      _protocolStats: { iasZone: { received: 0, lastTime: null } },
      log: () => {},
      _handleIASZoneStatus: () => { iasCalls++; },
    };

    wireFn.call(dev, iasCluster, JSON.stringify);
    dev._iasZoneListenersReady = true;
    wireFn.call(dev, iasCluster, JSON.stringify);

    iasCluster.onZoneStatusChangeNotification({ payload: { zoneStatus: 1 } });
    assert.strictEqual(prevCalls, 1);
    assert.strictEqual(iasCalls, 1);
  });

  it('coerces zigbee-clusters Bitmap objects and primitive numbers in occupancySensing', () => {
    const src = loadSource();
    const transform = buildOccupancyTransform(src);
    const dev = { getSetting: () => false, log: () => {} };

    assert.strictEqual(transform.call(dev, { occupied: true }), true);
    assert.strictEqual(transform.call(dev, { occupied: false }), false);
    assert.strictEqual(transform.call(dev, { get: (k) => (k === 'occupied' ? true : undefined) }), true);
    assert.strictEqual(transform.call(dev, { get: (k) => (k === 'occupied' ? false : undefined) }), false);
    assert.strictEqual(transform.call(dev, { value: 1 }), true);
    assert.strictEqual(transform.call(dev, { bitmap: 1 }), true);
    assert.strictEqual(transform.call(dev, 1), true);
    assert.strictEqual(transform.call(dev, 0), false);
    assert.strictEqual(transform.call(dev, true), true);
    assert.strictEqual(transform.call(dev, false), false);
  });

  it('honors invert_presence setting with Bitmap occupancy values', () => {
    const src = loadSource();
    const transform = buildOccupancyTransform(src);
    const logs = [];
    const dev = {
      getSetting: (k) => (k === 'invert_presence'),
      log: (...a) => logs.push(a.join(' ')),
    };

    assert.strictEqual(transform.call(dev, { occupied: true }), false);
    assert.strictEqual(transform.call(dev, { occupied: false }), true);
    assert.ok(logs.some((l) => l.includes('Occupancy inversion: true -> false')));
  });

  it('loads the real UniversalDataHandler require(../UniversalDataHandler) since P3618', () => {
    const src = loadSource();
    assert.ok(/require\('\.\.\/UniversalDataHandler'\)/.test(src));
    assert.ok(!/require\('\.\.\/utils\/UniversalDataHandler'\)/.test(src));
  });
});