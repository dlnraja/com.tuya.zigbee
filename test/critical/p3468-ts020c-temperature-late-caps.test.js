'use strict';
// P3468 (forum 140352 #2298, TFD_Home): TS020C works for motion "but no temperature or anything".
// The TS020C node lists temperatureMeasurement 0x0402 and relativeHumidity 0x0405 on endpoint 1
// (ZHA quirks #5709 signatures for _TZ3250_int1a7ht and _TZ3250_n8vj4qkh). pir_sensor_2 had no
// listener and no capability for them, so a real value was dropped. Upstream units answer 0
// (dummy), so the capability is created only when a plausible value arrives. Exact couples only.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const EventEmitter = require('events');

const flush = () => new Promise((r) => setImmediate(r));

function fakePir(pid, mfr, clusters) {
  const Dev = require('../../drivers/pir_sensor_2/device');
  const d = Object.create(Dev.prototype);
  const caps = { alarm_motion: null, measure_battery: null, 'button.1': null, measure_voltage: null };
  const values = {};
  d.log = () => {}; d.error = () => {}; d.printNode = () => {};
  d.getData = () => ({ productId: pid });
  d.getSetting = (k) => {
    if (k === 'zb_product_id') { return pid; }
    return k === 'zb_manufacturer_name' ? mfr : undefined;
  };
  d.getStoreValue = () => undefined;
  d.hasCapability = (c) => Object.prototype.hasOwnProperty.call(caps, c);
  d.addCapability = async (c) => { caps[c] = null; };
  d.getCapabilityValue = (c) => {
    return Object.prototype.hasOwnProperty.call(values, c) ? values[c] : caps[c];
  };
  d.safeSetCapabilityValue = async (c, v) => { values[c] = v; };
  d.zclNode = { endpoints: { 1: { clusters } } };
  return { d, caps, values };
}

async function init(d) {
  const Parent = Object.getPrototypeOf(Object.getPrototypeOf(d));
  const orig = Parent.onNodeInit;
  Parent.onNodeInit = async () => {};
  try { await d.onNodeInit({ zclNode: d.zclNode }); } finally { Parent.onNodeInit = orig; }
}

function measCluster(answer) {
  const c = new EventEmitter();
  c.reads = 0;
  c.readAttributes = async () => { c.reads += 1; return { measuredValue: answer }; };
  return c;
}

function tuyaFrame(dp, byte) {
  return { status: 0, transid: 1, dp, datatype: 4, length: 1, data: Buffer.from([byte]) };
}

describe('P3468 TS020C temperature / humidity from 0x0402 / 0x0405 (forum 140352 #2298)', () => {
  it('a real 0x0402 / 0x0405 report adds measure_temperature and measure_humidity', async () => {
    const temperatureMeasurement = measCluster(0);
    const relativeHumidity = measCluster(0);
    const { d, caps, values } = fakePir('TS020C', '_TZ3250_n8vj4qkh', { temperatureMeasurement, relativeHumidity });
    await init(d);
    temperatureMeasurement.emit('attr.measuredValue', 2150);
    relativeHumidity.emit('attr.measuredValue', 4820);
    await flush(); await flush();
    assert.ok(Object.prototype.hasOwnProperty.call(caps, 'measure_temperature'));
    assert.ok(Object.prototype.hasOwnProperty.call(caps, 'measure_humidity'));
    assert.strictEqual(values.measure_temperature, 21.5);
    assert.strictEqual(values.measure_humidity, 48.2);
  });

  it('negative temperature as uint16 is decoded as int16', () => {
    const { decodeTemperature } = require('../../lib/zigbee/Ts020cRx');
    assert.strictEqual(decodeTemperature(0xFF38), -2);
    assert.strictEqual(decodeTemperature(-200), -2);
  });

  it('dummy / invalid values never create a capability (0, 0x8000, 0xFFFF, out of range)', async () => {
    const temperatureMeasurement = measCluster(0);
    const relativeHumidity = measCluster(0);
    const { d, caps } = fakePir('TS020C', '_TZ3250_n8vj4qkh', { temperatureMeasurement, relativeHumidity });
    await init(d);
    for (const v of [0, 0x8000, -32768, 9000]) { temperatureMeasurement.emit('attr.measuredValue', v); }
    for (const v of [0, 0xFFFF, 10001]) { relativeHumidity.emit('attr.measuredValue', v); }
    await flush(); await flush();
    assert.strictEqual(Object.prototype.hasOwnProperty.call(caps, 'measure_temperature'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(caps, 'measure_humidity'), false);
  });

  it('reads 0x0402 once when the node is awake (a frame came in), not at boot, max once per 6 h', async () => {
    const tuya = new EventEmitter();
    const temperatureMeasurement = measCluster(1934);
    const basic = { readAttributes: async () => ({}) };
    const { d, values } = fakePir('TS020C', '_TZ3250_int1a7ht', { tuya, temperatureMeasurement, basic });
    await init(d);
    assert.strictEqual(temperatureMeasurement.reads, 0, 'no read at boot (sleepy node)');
    tuya.emit('dataReport', tuyaFrame(1, 0));
    await flush(); await flush(); await flush();
    assert.strictEqual(temperatureMeasurement.reads, 1);
    assert.strictEqual(values.measure_temperature, 19.34);
    tuya.emit('dataReport', tuyaFrame(1, 1));
    await flush(); await flush();
    assert.strictEqual(temperatureMeasurement.reads, 1, 'cooldown: no second read');
  });

  it('other couples are untouched (TS020C unknown manufacturer, TS0601 radar)', async () => {
    for (const [pid, mfr] of [['TS020C', '_TZ3000_unknown1'], ['TS0601', '_TZ3250_n8vj4qkh']]) {
      const temperatureMeasurement = measCluster(2100);
      const { d, caps } = fakePir(pid, mfr, { temperatureMeasurement });
      await init(d);
      temperatureMeasurement.emit('attr.measuredValue', 2100);
      await flush(); await flush();
      assert.strictEqual(Object.prototype.hasOwnProperty.call(caps, 'measure_temperature'), false, `${mfr}|${pid}`);
      assert.strictEqual(temperatureMeasurement.reads, 0);
    }
  });

  it('motion left on with no frame for 30 min is cleared; a recent frame keeps it', async () => {
    const Rx = require('../../lib/zigbee/Ts020cRx');
    const { d, values } = fakePir('TS020C', '_TZ3250_n8vj4qkh', {});
    values.alarm_motion = true;
    d._p3468LastRx = Date.now() - (5 * 60 * 1000);
    assert.strictEqual(Rx.staleMotionCheck(d), false);
    assert.strictEqual(values.alarm_motion, true);
    d._p3468LastRx = Date.now() - Rx.STALE_MOTION_MS - 1000;
    assert.strictEqual(Rx.staleMotionCheck(d), true);
    await flush();
    assert.strictEqual(values.alarm_motion, false);
    const o = fakePir('TS0601', '_TZ3250_n8vj4qkh', {});
    o.values.alarm_motion = true;
    o.d._p3468LastRx = 1;
    assert.strictEqual(Rx.staleMotionCheck(o.d), false, 'other couples never cleared');
  });
});
