'use strict';
// WHY(P3635 / diag c126dd99 DomLAJO ZG-204Z + 722da7ad radar, v9.0.1718):
// HOBEIAN ZCL batteryPercentageRemaining=200 (frozen placeholder, voltage=30)
// overwrote the real DP121 percent (34.09/30%) with 100% on wake.
// Behavioural: drive the real _readBatteryWhileAwake with a fake device.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const UnifiedSensorBase = require('../../lib/devices/UnifiedSensorBase');
const { normalizeZclBatteryPercent } = require('../../lib/battery/zcl-percent');

function mkDevice({ current = 30, manufacturer = '_TZE200_hobeian', attrs }) {
  const writes = [];
  const stores = [];
  const device = {
    _destroyed: false,
    getCapabilityValue: () => current,
    getSetting: (k) => (k === 'zb_manufacturer_name' ? manufacturer : null),
    log: () => {},
    safeSetCapabilityValue: async (cap, val) => { writes.push([cap, val]); },
    setStoreValue: async (k, val) => { stores.push([k, val]); },
    _voltageToPercentCurve: () => 100,
    zclNode: { endpoints: { 1: { clusters: { powerConfiguration: {
      readAttributes: async () => attrs,
    } } } } },
  };
  return { device, writes, stores };
}

describe('P3635 ZCL battery 200 sentinel on wake (ZG-204Z diag)', () => {
  it('200 + placeholder voltage: no write, DP121 value kept', async () => {
    const { device, writes, stores } = mkDevice({
      current: 30, attrs: { batteryPercentageRemaining: 200, batteryVoltage: 30 },
    });
    await UnifiedSensorBase.prototype._readBatteryWhileAwake.call(device);
    assert.deepStrictEqual(writes, []);
    assert.deepStrictEqual(stores, []);
  });
  it('real percent still writes', async () => {
    const { device, writes } = mkDevice({
      current: 34, attrs: { batteryPercentageRemaining: 68, batteryVoltage: 30 },
    });
    await UnifiedSensorBase.prototype._readBatteryWhileAwake.call(device);
    assert.deepStrictEqual(writes, [['measure_battery', 68]]);
  });
  it('whitelisted manufacturer: 200 remains legitimate 100%', async () => {
    const { device, writes } = mkDevice({
      current: 90, manufacturer: '_TZ3000_lqmvrwa2',
      attrs: { batteryPercentageRemaining: 200, batteryVoltage: 30 },
    });
    await UnifiedSensorBase.prototype._readBatteryWhileAwake.call(device);
    assert.deepStrictEqual(writes, [['measure_battery', 100]]);
    assert.strictEqual(normalizeZclBatteryPercent(200,
      { manufacturer: '_TZ3000_lqmvrwa2', treat200AsSentinel: true }), 100);
    assert.strictEqual(normalizeZclBatteryPercent(200,
      { manufacturer: '_TZE200_hobeian', treat200AsSentinel: true }), null);
  });
});
