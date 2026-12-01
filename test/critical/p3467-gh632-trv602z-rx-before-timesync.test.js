'use strict';
// WHY(P3467 / GH#632 rocosol comment 2026-12-01 on 9.0.1655): TRV602Z _TZE204_ltwbm23f still showed
// measure_battery 0 and tuya_battery_low true, both "2 days ago" (Developer Tools screenshot), so the
// P3448 heal never ran, and the user saw the valve as silent. Root cause reproduced here: the heal sat
// behind TuyaEF00Manager.initialize, which AWAITS the startup time sync to this sleepy end device
// before it binds the EF00 datapoint listeners. While that TX is pending: zero EF00 listeners (every DP
// report dropped) and no heal. Sources: zhc tuya.ts TRV602Z [6, "battery", raw] (no battery_low DP,
// no heartbeat DP); ZHA tuya_trv.py _TZE204_ltwbm23f .tuya_battery(dp_id=6).
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const { EventEmitter } = require('events');


const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function harness(mfr) {
  // WHY: patch the Homey base through the REAL prototype chain above TuyaZigbeeDevice, whatever
  // 'homey' stub other suites left cached under homey-zigbeedriver.
  const TuyaZigbeeDevice = require('../../lib/tuya/TuyaZigbeeDevice');
  const protos = [];
  for (let o = Object.getPrototypeOf(TuyaZigbeeDevice.prototype); o && o !== Object.prototype; o = Object.getPrototypeOf(o)) { protos.push(o); }
  const values = {
    target_temperature: 22.5, measure_temperature: 25, thermostat_mode: 'heat', measure_battery: 0,
    child_lock: false, tuya_battery_low: true,
  };
  const patch = {
    async setCapabilityValue(c, v) { values[c] = v; },
    async addCapability(c) { if (!(c in values)) {values[c] = null;} },
    async removeCapability(c) { delete values[c]; },
    registerCapabilityListener() {},
    async setCapabilityOptions() {},
    getCapabilityOptions() { return {}; },
    async setUnavailable() {}, async setAvailable() {}, async setWarning() {}, async unsetWarning() {},
  };
  const own = Object.prototype.hasOwnProperty;
  const undo = [];
  for (const proto of protos) {
    for (const k of Object.keys(patch)) {
      if (!own.call(proto, k) && proto !== protos[protos.length - 1]) { continue; }
      undo.push([proto, k, own.call(proto, k) ? Object.getOwnPropertyDescriptor(proto, k) : null]);
      Object.defineProperty(proto, k, { value: patch[k], writable: true, configurable: true });
    }
  }
  const restore = () => { for (const [proto, k, desc] of undo.reverse()) { if (desc) { Object.defineProperty(proto, k, desc); } else { delete proto[k]; } } };

  // Sleepy end device: every TX stays queued (never resolves) - like a valve that is not polling.
  const pending = () => new Promise(() => {});
  const cluster = (name) => new Proxy(new EventEmitter(), {
    get(t, p) {
      if (p in t) {return typeof t[p] === 'function' ? t[p].bind(t) : t[p];}
      if (p === 'name') {return name;}
      if (p === 'attributes') {return {};}
      if (p === 'then') {return undefined;}
      return pending;
    },
  });
  const tuya = cluster('tuya');
  const clusters = { basic: cluster('basic'), groups: cluster('groups'), scenes: cluster('scenes'), tuya, manuSpecificTuya: tuya };
  const zclNode = {
    endpoints: { 1: { clusters, bind: pending, bindings: {}, on() {}, emit() {} } },
    manufacturerName: mfr, modelId: 'TS0601', on() {}, sendFrame: pending,
  };
  const settings = { zb_manufacturer_name: mfr, zb_product_id: 'TS0601', tuya_time_sync: true };
  const store = {};
  const Cls = require('../../drivers/device_radiator_valve/device.js');
  const d = Object.create(Cls.prototype);
  const flow = { trigger: async () => {}, registerRunListener() {} };
  d.homey = {
    setTimeout: (f, ms) => setTimeout(f, Math.min(ms, 5)), clearTimeout, setInterval: () => 0, clearInterval: () => {},
    __: (x) => typeof x === 'string' ? x : (x && x.en) || '', i18n: { getLanguage: () => 'en' },
    settings: { get: () => null, set: () => {}, on() {} }, app: {}, on() {},
    flow: { getDeviceTriggerCard: () => flow, getConditionCard: () => flow, getActionCard: () => flow },
    notifications: { createNotification: async () => {} }, api: { realtime() {} }, version: '13.0.0',
  };
  d.driver = { id: 'device_radiator_valve', manifest: { id: 'device_radiator_valve', capabilities: Object.keys(values) }, getDevices: () => [] };
  d.node = { sendFrame: pending };
  d.zclNode = zclNode;
  d.getData = () => ({ id: `p3467-${mfr}` });
  d.getName = () => 'TRV';
  d.getSetting = (k) => settings[k];
  d.getSettings = () => ({ ...settings });
  d.setSettings = async (o) => { Object.assign(settings, o); };
  d.getStoreValue = (k) => store[k];
  d.getStore = () => ({ ...store });
  d.setStoreValue = async (k, v) => { store[k] = v; };
  d.unsetStoreValue = async (k) => { delete store[k]; };
  d.getCapabilities = () => Object.keys(values);
  d.hasCapability = (c) => Object.prototype.hasOwnProperty.call(values, c);
  d.getCapabilityValue = (c) => values[c];
  d.getClass = () => 'thermostat';
  d.log = () => {};
  d.error = () => {};
  const stop = () => { d._destroyed = true; restore(); };
  return { d, zclNode, tuya, values, stop };
}

const dpFrame = (dp, data) => ({ status: 0, transid: 1, dp, datatype: 2, length: data.length, data: Buffer.from(data) });

describe('P3467 GH#632 TRV602Z heal + EF00 RX never wait for the startup time sync', () => {
  it('clears the stale 0 % and low flag even while every TX to the sleepy valve is still queued', async () => {
    const h = harness('_TZE204_ltwbm23f');
    try {
      h.d.onNodeInit({ zclNode: h.zclNode }).catch(() => {});
      await tick();
      assert.strictEqual(h.values.measure_battery, null, 'battery must go back to "no reading", not stay 0');
      assert.strictEqual(h.values.tuya_battery_low, false);
    } finally { h.stop(); }
  });

  it('binds the EF00 datapoint listeners before the time sync, so a DP5 report is not dropped', async () => {
    const h = harness('_TZE204_ltwbm23f');
    try {
      h.d.onNodeInit({ zclNode: h.zclNode }).catch(() => {});
      await tick();
      assert.ok(h.tuya.listenerCount('dataReport') > 0, 'EF00 dataReport listener must exist during the pending time sync');
      h.tuya.emit('dataReport', dpFrame(5, [0, 0, 0, 215]));
      await tick();
      assert.strictEqual(h.values.measure_temperature, 21.5);
    } finally { h.stop(); }
  });

  // WHY: the heal's null write armed the 5 min battery throttle and ate the first real DP6 %.
  it('a real DP6 % after the heal repaints the battery at once; a DP6 0 placeholder stays skipped', async () => {
    const h = harness('_TZE284_ltwbm23f');
    try {
      h.d.onNodeInit({ zclNode: h.zclNode }).catch(() => {});
      await tick();
      h.tuya.emit('dataReport', dpFrame(6, [0, 0, 0, 0]));
      await tick();
      assert.strictEqual(h.values.measure_battery, null);
      h.tuya.emit('dataReport', dpFrame(6, [0, 0, 0, 87]));
      await tick();
      assert.strictEqual(h.values.measure_battery, 87);
    } finally { h.stop(); }
  });

  it('first live DP of the session also heals a 0 painted after init (exact couples only)', async () => {
    const Cls = require('../../drivers/device_radiator_valve/device.js');
    const mk = (mfr) => {
      const d = Object.create(Cls.prototype);
      const values = { measure_battery: 0, tuya_battery_low: true };
      d._resolveMfr = () => mfr;
      d.getSetting = () => undefined;
      d.log = () => {};
      d.hasCapability = (c) => Object.prototype.hasOwnProperty.call(values, c);
      d.getCapabilityValue = (c) => values[c];
      d.safeSetCapabilityValue = async (c, v) => { values[c] = v; return true; };
      return { d, values };
    };
    const t = mk('_TZE204_qyr2m29i');
    assert.strictEqual(typeof t.d._healTrv602zOnFirstFrame, 'function');
    t.d._healTrv602zOnFirstFrame();
    await tick();
    assert.strictEqual(t.values.measure_battery, null);
    const other = mk('_TZE200_rxq4iti9');
    other.d._healTrv602zOnFirstFrame();
    await tick();
    assert.strictEqual(other.values.measure_battery, 0, 'TRV06 / other profiles are never touched');
  });

  it('the early EF00 bind is opt-in for the TRV602Z couples only', () => {
    const Cls = require('../../drivers/device_radiator_valve/device.js');
    const mk = (mfr) => { const d = Object.create(Cls.prototype); d._resolveMfr = () => mfr; return d; };
    assert.strictEqual(mk('_TZE204_ltwbm23f')._wantsEf00RxBeforeTimeSync(), true);
    assert.strictEqual(mk('_TZE200_rxq4iti9')._wantsEf00RxBeforeTimeSync(), false);
    assert.strictEqual(mk('_TZE204_ogx8u5z6')._wantsEf00RxBeforeTimeSync(), false);
  });
});
