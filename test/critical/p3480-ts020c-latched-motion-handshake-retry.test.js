'use strict';
// P3480 (forum 140352 #2298, TFD_Home 2nd TS020C: motion always active + warning triangle).
// ZHA quirks #5709 (nquzaima, _TZ3250_n8vj4qkh): no frame until the Tuya magic packet; clusters
// 0x0400/0x0402/0x0405 are dummies. Fixes: stale-motion clear for every TS020C (typed manufacturer
// of unit 2 was never proven), bounded handshake retry for a node that never wakes the app,
// stale unavailable/warning healed by a real frame, IAS enroll on wake, battery frame = RX.
require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const EventEmitter = require('events');

const flush = () => new Promise((r) => setImmediate(r));

function fakePir(pid, mfr, clusters, extra = {}) {
  const Dev = require('../../drivers/pir_sensor_2/device');
  const d = Object.create(Dev.prototype);
  const values = {};
  const caps = { alarm_motion: null, measure_battery: null, 'button.1': null, measure_voltage: null };
  d.log = () => {}; d.error = () => {}; d.printNode = () => {};
  d.getData = () => ({ productId: pid });
  d.getSetting = (k) => (k === 'zb_product_id' ? pid : (k === 'zb_manufacturer_name' ? mfr : undefined));
  d.getStoreValue = () => undefined;
  d.hasCapability = (c) => Object.prototype.hasOwnProperty.call(caps, c);
  d.addCapability = async (c) => { caps[c] = null; };
  d.getCapabilityValue = (c) => (Object.prototype.hasOwnProperty.call(values, c) ? values[c] : caps[c]);
  d.safeSetCapabilityValue = async (c, v) => { values[c] = v; };
  d.zclNode = { endpoints: { 1: { clusters } } };
  Object.assign(d, extra);
  return { d, values };
}

async function init(d) {
  const Parent = Object.getPrototypeOf(Object.getPrototypeOf(d));
  const orig = Parent.onNodeInit;
  Parent.onNodeInit = async () => {};
  try { await d.onNodeInit({ zclNode: d.zclNode }); } finally { Parent.onNodeInit = orig; }
}

function clear(d) {
  for (const k of ['_p3480RetryTimer', '_p3468StaleTimer']) {
    if (d[k]) { clearTimeout(d[k]); d[k] = null; }
  }
}

describe('P3480 TS020C unit 2: latched motion + warning (forum 140352 #2298)', () => {
  it('stale motion is cleared on any TS020C (unknown manufacturer too), never on another pid', () => {
    const Rx = require('../../lib/zigbee/Ts020cRx');
    for (const mfr of ['_TZ3250_n8vj4qkh', '_TZ3000_unknown1']) {
      const { d, values } = fakePir('TS020C', mfr, {});
      values.alarm_motion = true;
      d._p3468LastRx = Date.now() - Rx.STALE_MOTION_MS - 1000;
      assert.strictEqual(Rx.staleMotionCheck(d), true, mfr);
    }
    const o = fakePir('TS0601', '_TZ3000_unknown1', {});
    o.values.alarm_motion = true;
    o.d._p3468LastRx = 1;
    assert.strictEqual(Rx.staleMotionCheck(o.d), false);
  });

  it('init arms the stale-motion timer for a TS020C with an unknown manufacturer', async () => {
    const { d } = fakePir('TS020C', '_TZ3000_unknown1', {});
    await init(d);
    assert.ok(d._p3468StaleTimer, 'stale timer armed');
    clear(d);
  });

  it('a failed handshake (node asleep, no frame ever) schedules a bounded retry, not a storm', async () => {
    const Rx = require('../../lib/zigbee/Ts020cRx');
    const { d } = fakePir('TS020C', '_TZ3250_n8vj4qkh', {});
    Rx.noteWake(d, d.zclNode, 'init');
    await flush(); await flush(); await flush();
    assert.ok(d._p3480RetryTimer, 'retry scheduled');
    assert.ok(Rx.MAGIC_RETRY_DELAYS_MS[0] >= 10 * 60 * 1000, 'first retry not before 10 min');
    assert.ok(Rx.MAGIC_RETRY_DELAYS_MS.length <= 6, 'bounded');
    assert.strictEqual(Rx.scheduleMagicRetry(d, d.zclNode), false, 'one timer at a time');
    d._p3480RetryCount = Rx.MAGIC_RETRY_DELAYS_MS.length;
    clear(d);
    assert.strictEqual(Rx.scheduleMagicRetry(d, d.zclNode), false, 'bounded: no more after the last');
    const o = fakePir('TS0601', '_TZ3250_n8vj4qkh', {});
    Rx.noteWake(o.d, o.d.zclNode, 'init');
    await flush();
    assert.ok(!o.d._p3480RetryTimer, 'other pids untouched');
  });

  it('a real frame clears a stale "not reachable" flag but keeps a wrong-driver / battery warning', () => {
    const Rx = require('../../lib/zigbee/Ts020cRx');
    const st = { avail: false, reason: 'Device not reachable', warn: 'Device not reachable', sa: 0, uw: 0 };
    const { d } = fakePir('TS020C', '_TZ3250_n8vj4qkh', {}, {
      getAvailable: () => st.avail,
      getUnavailableReason: () => st.reason,
      getWarning: () => st.warn,
      setAvailable: async () => { st.sa += 1; },
      unsetWarning: async () => { st.uw += 1; },
    });
    assert.strictEqual(Rx.healOnRx(d), true);
    assert.strictEqual(st.sa, 1);
    assert.strictEqual(st.uw, 1);
    st.reason = 'Wrong driver (x). Remove device and re-add'; st.warn = 'Battery low: 15% - Replace soon';
    assert.strictEqual(Rx.healOnRx(d), false);
    assert.strictEqual(st.sa, 1);
    assert.strictEqual(st.uw, 1);
  });

  it('IAS enroll on wake: once, only when not enrolled', async () => {
    const Rx = require('../../lib/zigbee/Ts020cRx');
    const mk = (zoneState) => {
      const ias = new EventEmitter();
      ias.enrolls = 0;
      ias.readAttributes = async () => ({ zoneState });
      ias.zoneEnrollResponse = async () => { ias.enrolls += 1; };
      return ias;
    };
    const a = mk('notEnrolled');
    const A = fakePir('TS020C', '_TZ3250_n8vj4qkh', { iasZone: a });
    assert.strictEqual(Rx.enrollOnWake(A.d, A.d.zclNode), true);
    assert.strictEqual(Rx.enrollOnWake(A.d, A.d.zclNode), false, 'once per boot');
    await flush(); await flush(); await flush();
    assert.strictEqual(a.enrolls, 1);
    const b = mk('enrolled');
    const B = fakePir('TS020C', '_TZ3250_n8vj4qkh', { iasZone: b });
    Rx.enrollOnWake(B.d, B.d.zclNode);
    await flush(); await flush(); await flush();
    assert.strictEqual(b.enrolls, 0, 'already enrolled: nothing sent');
  });

  it('a battery report counts as a frame (re-arms stale window, heals a stale flag)', async () => {
    const powerConfiguration = new EventEmitter();
    const st = { sa: 0 };
    const { d } = fakePir('TS020C', '_TZ3250_n8vj4qkh', { powerConfiguration }, {
      getAvailable: () => false,
      getUnavailableReason: () => 'Device not reachable',
      setAvailable: async () => { st.sa += 1; },
    });
    await init(d);
    d._p3468LastRx = 1;
    powerConfiguration.emit('attr.batteryPercentageRemaining', 180);
    await flush();
    assert.ok(Date.now() - d._p3468LastRx < 5000, 'LastRx refreshed');
    assert.strictEqual(st.sa, 1);
    clear(d);
  });
});
