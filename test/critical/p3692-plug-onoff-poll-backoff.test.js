'use strict';
/**
 * P3692 - diag a721bd7b ("Nie dziala"): replace unbounded 15 s onOff polling
 * in drivers/plug and drivers/outdoor_plug with bounded exponential backoff
 * (2/4/8/16 min, capped at 30 min) using Homey-owned timers.
 */
require('../_support/homey-stub');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const _nodeTest = typeof globalThis.describe === 'function' && typeof globalThis.it === 'function'
  ? null
  : require('node:test');
const describe = _nodeTest ? _nodeTest.describe : globalThis.describe;
const it = _nodeTest ? _nodeTest.it : globalThis.it;

const ROOT = path.join(__dirname, '..', '..');

function makePlugDevice(relPath) {
  const Dev = require(path.join(ROOT, relPath));
  const d = Object.create(Dev.prototype);
  const timers = [];
  const cleared = [];
  const listeners = {};
  const caps = {};
  let reads = 0;
  let shouldFail = true;
  let readValue = true;
  const onOffCluster = {
    async readAttributes() {
      reads += 1;
      if (shouldFail) {throw new Error('unreachable');}
      return { onOff: readValue };
    },
    on(evt, fn) { listeners[evt] = fn; },
  };
  Object.assign(d, {
    homey: {
      setInterval(fn) { timers.push(fn); return timers.length; },
      clearInterval(id) { cleared.push(id); },
      setTimeout() { return 0; },
      clearTimeout() {},
      app: { info() {}, log() {}, warn() {}, error() {} },
    },
    getName: () => 'test-plug',
    getData: () => ({}),
    getStoreValue: () => undefined,
    setStoreValue: async () => {},
    _diagLogger: { info() {}, log() {}, warn() {}, error() {}, debug() {} },
    log() {},
    error() {},
    safeSetCapabilityValue: async (c, v) => { caps[c] = v; },
    setCapabilityValue: async (c, v) => { caps[c] = v; },
  });
  const zclNode = { endpoints: { 1: { clusters: { onOff: onOffCluster } } } };
  return {
    d,
    zclNode,
    timers,
    cleared,
    listeners,
    caps,
    getReads: () => reads,
    setFail: (v) => { shouldFail = v; },
    setReadValue: (v) => { readValue = v; },
  };
}

describe('P3692 plug & outdoor_plug onOff poll exponential backoff', () => {
  it('removes pollInterval: 15000 and stops poll timer in onDeleted()', () => {
    for (const rel of ['drivers/plug/device.js', 'drivers/outdoor_plug/device.js']) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.ok(!/pollInterval\s*:\s*15000/.test(src), `${rel} must not use pollInterval: 15000`);
      assert.ok(src.includes('this._stopOnOffPoll()'), `${rel} must stop poll timer in onDeleted()`);
      assert.ok(src.includes('this.homey.setInterval'), `${rel} must use Homey-owned setInterval`);
      assert.ok(!/\.setCapabilityValue\s*\(/.test(src), `${rel} must use safeSetCapabilityValue (TITAN v5)`);
    }
  });

  it('drivers/plug backs off exponentially (2m->4m->cap 30m), skips window, resets on success, clears on delete', async () => {
    const fx = makePlugDevice('drivers/plug/device.js');
    const Parent = Object.getPrototypeOf(Object.getPrototypeOf(fx.d));
    const origDel = Parent.onDeleted;
    let superDelCalls = 0;
    Parent.onDeleted = () => { superDelCalls += 1; };
    try {
      fx.d._startOnOffPoll(fx.zclNode);
      const tick = fx.timers[0];
      assert.strictEqual(typeof tick, 'function', 'expected interval callback');

      await tick();
      assert.strictEqual(fx.getReads(), 1);
      assert.strictEqual(fx.d._onOffPollFailures, 1);
      const d1 = fx.d._onOffPollNextAt - Date.now();
      assert.ok(d1 > 1.5 * 60 * 1000 && d1 <= 2 * 60 * 1000 + 50, `expected ~2 min backoff, got ${d1}`);

      await tick();
      assert.strictEqual(fx.getReads(), 1, 'tick inside backoff window must not poll');

      fx.d._onOffPollNextAt = 0;
      await tick();
      assert.strictEqual(fx.getReads(), 2);
      assert.strictEqual(fx.d._onOffPollFailures, 2);
      const d2 = fx.d._onOffPollNextAt - Date.now();
      assert.ok(d2 > d1, 'backoff must grow exponentially');

      fx.d._onOffPollFailures = 10;
      fx.d._recordOnOffPollOutcome(false);
      const dCap = fx.d._onOffPollNextAt - Date.now();
      assert.ok(dCap <= 30 * 60 * 1000 + 50, `backoff must cap at 30 min, got ${dCap}`);

      fx.d._onOffPollNextAt = 0;
      fx.setFail(false);
      fx.setReadValue(false);
      await tick();
      assert.strictEqual(fx.getReads(), 3);
      assert.strictEqual(fx.caps.onoff, false);
      assert.strictEqual(fx.d._onOffPollFailures, 0);
      assert.strictEqual(fx.d._onOffPollNextAt, 0);

      fx.d.onDeleted();
      assert.deepStrictEqual(fx.cleared, [1], 'onDeleted must clear interval timer');
      assert.strictEqual(superDelCalls, 1, 'onDeleted must call super.onDeleted()');
    } finally {
      Parent.onDeleted = origDel;
    }
  });

  it('drivers/outdoor_plug backs off, resets on attr.onOff event, and clears on delete', async () => {
    const fx = makePlugDevice('drivers/outdoor_plug/device.js');
    const Parent = Object.getPrototypeOf(Object.getPrototypeOf(fx.d));
    const origDel = Parent.onDeleted;
    let superDelCalls = 0;
    Parent.onDeleted = () => { superDelCalls += 1; };
    try {
      fx.d._startOnOffPoll(fx.zclNode);
      const tick = fx.timers[0];
      assert.strictEqual(typeof tick, 'function');

      await tick();
      assert.strictEqual(fx.getReads(), 1);
      assert.strictEqual(fx.d._onOffPollFailures, 1);
      assert.ok(fx.d._onOffPollNextAt > Date.now());

      assert.strictEqual(typeof fx.listeners['attr.onOff'], 'function', 'expected attr.onOff reset listener');
      fx.listeners['attr.onOff']();
      assert.strictEqual(fx.d._onOffPollFailures, 0);
      assert.strictEqual(fx.d._onOffPollNextAt, 0);

      fx.d.onDeleted();
      assert.deepStrictEqual(fx.cleared, [1], 'onDeleted must clear interval timer');
      assert.strictEqual(superDelCalls, 1, 'onDeleted must call super.onDeleted()');
    } finally {
      Parent.onDeleted = origDel;
    }
  });
});
