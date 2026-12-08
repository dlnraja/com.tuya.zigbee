'use strict';
// P3538 (diag 9.0.1677, SGS01Z soil sensor _TZE284_aao3yzhs|TS0601): one compound EF00 frame
// (DP3 moisture declared 4 B inside a 30 B buffer, then DP5 temperature and DP15 battery) reached
// both the BoundCluster handler and the cluster 'response' listener, so DP3 was applied twice and
// the single-DP path ignored the declared length. Locks: one frame is handled once, and the
// single-DP path splits a compound buffer like the bound path does.
require('../setup/host-env.js');
const Module = require('module');
const testApi = global.describe && global.it ? global : require('node:test');
const { describe, it } = testApi;
const assert = require('node:assert/strict');

function loadDevice() {
  const orig = Module._load;
  Module._load = function (r, ...a) {
    if (r === 'homey') {return { Device: class {}, Driver: class {}, App: class {}, SimpleClass: class {} };}
    if (r === 'homey-zigbeedriver') {
      class ZigBeeDevice {}
      class ZigBeeDriver {}
      return { ZigBeeDevice, ZigBeeDriver, ZigBeeLightDevice: class extends ZigBeeDevice {}, ZigBeeXYLightDevice: class extends ZigBeeDevice {}, CLUSTER: {}, debug: () => {} };
    }
    return orig.call(this, r, ...a);
  };
  try { return require('../../lib/devices/TuyaUnifiedDevice'); } finally { Module._load = orig; }
}
const TuyaUnifiedDevice = loadDevice();

const be32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n, 0); return b; };
const tlv = (dp, type, buf) => Buffer.concat([Buffer.from([dp, type, 0, buf.length]), buf]);

function fake() {
  const dev = Object.create(TuyaUnifiedDevice.prototype);
  dev.handled = [];
  dev.log = () => {};
  dev._handleDP = (dp, v) => { dev.handled.push([dp, v]); };
  dev._parseCompoundSubDPsInline = (buf) => { dev.handled.push(['sub', buf.length]); };
  return dev;
}

describe('P3538 EF00 double-path dedupe + compound split', () => {
  it('second delivery of the same frame (same transid/dp/bytes) is skipped', () => {
    const dev = fake();
    const p = { transid: 7, dp: 3, datatype: 2, length: 4, data: be32(18) };
    assert.equal(dev._tuyaFrameAlreadyHandled(p), false);
    assert.equal(dev._tuyaFrameAlreadyHandled({ ...p }), true);
  });

  it('a frame without transid is never deduped (genuine repeats kept)', () => {
    const dev = fake();
    const p = { dp: 3, datatype: 2, length: 4, data: be32(18) };
    assert.equal(dev._tuyaFrameAlreadyHandled(p), false);
    assert.equal(dev._tuyaFrameAlreadyHandled(p), false);
  });

  it('dedupe map stays bounded', () => {
    const dev = fake();
    for (let i = 0; i < 500; i++) { dev._tuyaFrameAlreadyHandled({ transid: i, dp: 3, data: be32(i) }); }
    assert.ok(dev._tuyaSeenFrames.size <= 33);
  });

  it('single-DP path splits a compound buffer: DP3 = first 4 bytes, rest parsed as sub-DPs', () => {
    const dev = fake();
    const rest = Buffer.concat([tlv(5, 2, be32(227)), tlv(15, 2, be32(81))]);
    dev._processTuyaData({ transid: 9, dp: 3, datatype: 2, length: 4, data: Buffer.concat([be32(18), rest]) });
    assert.deepEqual(dev.handled[0], [3, 18]);
    assert.deepEqual(dev.handled[1], ['sub', rest.length]);
    assert.equal(dev.handled.length, 2);
  });

  it('same frame through the single-DP path after the bound path is not applied twice', () => {
    const dev = fake();
    const frame = { transid: 11, dp: 3, datatype: 2, length: 4, data: be32(18) };
    assert.equal(dev._tuyaFrameAlreadyHandled(frame), false); // bound path handled it
    dev._processTuyaData({ ...frame });
    assert.equal(dev.handled.length, 0);
  });
});
