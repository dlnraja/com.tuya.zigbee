'use strict';

const { describe, it: baseIt } = require('../_support/dual-runner');
const { mock } = require('node:test');

// WHY: run the same regression tests under node --test and Mocha.
let cleanups = [];
function test(name, fn) {
  baseIt(name, async () => {
    const t = { mock, after: (cb) => cleanups.push(cb) };
    try {
      await fn(t);
    } finally {
      const pending = cleanups;
      cleanups = [];
      try {
        for (const cb of pending) {await cb();}
      } finally {
        mock.timers.reset();
        mock.restoreAll();
      }
    }
  });
}
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const TuyaLocalClient = require('../../lib/tuya-local/TuyaLocalClient');

const FAN = { 1: false, 2: 'normal', 3: 6, 8: 'forward', 15: false, 16: 38, 17: 0, 22: 'off' };
const flush = async () => { for (let i = 0; i < 5; i++) {await Promise.resolve();} };

async function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000000 });
  const devices = [];
  class Fake extends EventEmitter {
    constructor() { super(); this.queries = 0; this.query = async () => undefined; devices.push(this); }
    connect() { this.emit('connected'); return Promise.resolve(); }
    disconnect() { setImmediate(() => this.emit('disconnected')); }
    refresh() { return Promise.resolve(); }
    get(opts) { this.queries++; assert.deepEqual(opts, { schema: true }); return this.query(this); }
    set() { return this.failSet ? Promise.reject(new Error('Command timeout')) : Promise.resolve(); }
  }
  const previous = TuyaLocalClient.__TuyAPI;
  TuyaLocalClient.__TuyAPI = Fake;
  const c = new TuyaLocalClient({
    id: 'fan-test', key: '0123456789abcdef', ip: '192.0.2.1', version: '3.3',
    autoDetectProtocol: false, pollIntervalMs: 60000, minCommandInterval: 0,
  });
  c._startHeartbeat = function () {};
  c._scheduleReconnect = function () { this.reconnects = (this.reconnects || 0) + 1; };
  let disconnects = 0;
  c.on('disconnected', () => { disconnects++; });
  await c.connect();
  devices.at(-1).emit('data', { dps: FAN });
  const advance = async (ms, heartbeat = false) => {
    let left = ms;
    while (left > 0) {
      const step = Math.min(left, 10000);
      t.mock.timers.tick(step);
      left -= step;
      if (heartbeat && c.connected) {c._device.emit('heartbeat');}
      await flush();
    }
  };
  const reconnect = async () => {
    await c.connect();
    c._device.emit('data', { dps: FAN });
  };
  t.after(async () => {
    await c.destroy();
    if (previous === undefined) {delete TuyaLocalClient.__TuyAPI;} else {TuyaLocalClient.__TuyAPI = previous;}
  });
  return { c, advance, reconnect, disconnects: () => disconnects };
}

describe('Wi-Fi idle device watchdog (2026-12-29 fan diagnostic)', () => {
  test('keeps an idle fan connected when a full DP_QUERY returns its unchanged state', async (t) => {
    const f = await fixture(t);
    const d = f.c._device;
    d.query = async (dev) => { dev.emit('data', { dps: FAN }); return { dps: FAN }; };
    const updates = [];
    f.c.on('dp-update', (x) => updates.push(x));
    for (let i = 0; i < 5; i++) {await f.advance(190000, true);}
    assert.equal(f.c.connected, true);
    assert.equal(f.disconnects(), 0);
    assert.ok(d.queries >= 4);
    assert.equal(updates.length, d.queries, 'event response is not delivered twice');
  });

  test('also applies a full status returned only by the query promise', async (t) => {
    const f = await fixture(t);
    f.c._device.query = async () => ({ dps: { ...FAN, 1: true } });
    await f.advance(180000, true);
    assert.equal(f.c.connected, true);
    assert.equal(f.c.lastDps[1], true);
    assert.equal(f.disconnects(), 0);
  });

  test('recovers once, then keeps a confirmed idle device alive while heartbeats continue', async (t) => {
    const f = await fixture(t);
    await f.advance(190000, true);
    await new Promise((r) => setImmediate(r));
    assert.equal(f.c.connected, false);
    assert.equal(f.disconnects(), 1, 'one notification per forced disconnect');
    await f.reconnect();
    await f.advance(40 * 60 * 1000, true);
    assert.equal(f.c.connected, true);
    assert.equal(f.disconnects(), 1);
  });

  test('still reconnects when neither data nor heartbeats prove the device is alive', async (t) => {
    const f = await fixture(t);
    await f.advance(190000, false);
    await f.reconnect();
    await f.advance(190000, false);
    assert.equal(f.c.connected, false);
    assert.equal(f.c._lastDisconnectReason, 'stale-data');
  });

  test('reconnects a learned idle device after its control command times out', async (t) => {
    const f = await fixture(t);
    await f.advance(190000, true);
    await f.reconnect();
    await f.advance(190000, true);
    assert.equal(f.c.connected, true);
    const d = f.c._device;
    d.failSet = true;
    const p = f.c.setDP(1, true);
    const rejected = assert.rejects(p, /timeout/);
    await f.advance(1000, true);
    await rejected;
    assert.equal(f.c.connected, false);
  });

  test('ignores a late query response after destruction', async (t) => {
    const f = await fixture(t);
    let resolve;
    f.c._device.query = () => new Promise((r) => { resolve = r; });
    await f.advance(180000, true);
    assert.equal(typeof resolve, 'function');
    await f.c.destroy();
    resolve({ dps: { ...FAN, 1: true } });
    await flush();
    assert.equal(f.c.lastDps[1], false);
    assert.equal(f.c._dataWatchdogTimer, null);
  });
});
