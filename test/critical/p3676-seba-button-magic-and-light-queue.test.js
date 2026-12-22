'use strict';

/**
 * P3676 - Forum 140352 #2367 & #2368 (@Seba):
 * 1) Sleepy TS0041 buttons (_TZ3000_rsqqkdxv and siblings) must still receive the Tuya magic
 *    packet via raw sendFrame during initial pairing (isFirstInit === true), while keeping
 *    P3265 CR2032 protection (no sendFrame) on subsequent boots / idle wakes.
 * 2) TuyaZigBeeLightDevice.changeOnOff serializes rapid toggles and coalesces intermediate
 *    pending commands (latest-wins) so overlapping ZCL 0x0006 frames do not time out.
 * 3) ZigbeeLibBackports.onOffWithDimReadback cancels stale 1s dim read-backs when a newer
 *    on/off command supersedes them.
 * 4) TuyaZigBeeLightDevice.readColorControlAttributes skips 0x0300 reads on dim-only lights
 *    with no color capabilities.
 */

require('../_support/homey-stub');
const { describe, it } = require('../_support/dual-runner');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { sendTuyaMagicPacket, isExactSleepyButtonProfile } = require('../../lib/zigbee/TuyaMagicPacket');
const { onOffWithDimReadback } = require('../../lib/zigbee/ZigbeeLibBackports');
const TuyaZigBeeLightDevice = require('../../lib/TuyaZigBeeLightDevice');

function makeSleepyButton(isFirstInitVal) {
  const logs = [];
  return {
    logs,
    driver: { id: 'button_wireless_1' },
    log(msg) { logs.push(String(msg)); },
    getStoreValue() { return undefined; },
    setStoreValue() { return Promise.resolve(); },
    isFirstInit() { return isFirstInitVal; },
    getDeviceProfile() {
      return {
        skipBatteryReporting: true,
        sceneSwitch: true,
        noEf00: true,
      };
    },
  };
}

function makeBasicZcl(stats) {
  return {
    endpoints: {
      1: {
        clusters: {
          basic: {
            async readAttributes() {
              stats.reads += 1;
              throw new Error('4 is not a valid attribute of basic');
            },
            async sendFrame() {
              stats.frames += 1;
              return true;
            },
          },
        },
      },
    },
  };
}

describe('P3676 sleepy button first-pair magic packet & light rapid-toggle hardening', () => {
  it('TuyaMagicPacket keeps P3265 no-sendFrame on sleepy button subsequent boot', async () => {
    const dev = makeSleepyButton(false);
    assert.strictEqual(isExactSleepyButtonProfile(dev), true);
    const stats = { reads: 0, frames: 0 };
    const ok = await sendTuyaMagicPacket(dev, makeBasicZcl(stats), 1, { forceAlways: true });
    assert.strictEqual(ok, false);
    assert.strictEqual(stats.reads, 1);
    assert.strictEqual(stats.frames, 0);
  });

  it('TuyaMagicPacket sends raw sendFrame on sleepy button during isFirstInit pairing', async () => {
    const dev = makeSleepyButton(true);
    assert.strictEqual(isExactSleepyButtonProfile(dev), true);
    const stats = { reads: 0, frames: 0 };
    const ok = await sendTuyaMagicPacket(dev, makeBasicZcl(stats), 1, { forceAlways: true });
    assert.strictEqual(ok, true);
    assert.strictEqual(stats.reads, 1);
    assert.strictEqual(stats.frames, 1);
  });

  it('button_wireless_1 invokes sendTuyaMagicPacket early with allowSleepySendFrame on isFirstInit', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../drivers/button_wireless_1/device.js'), 'utf8');
    const idxMagic = src.indexOf('allowSleepySendFrame: true');
    const idxSuper = src.indexOf('super.onNodeInit({ zclNode })');
    assert.ok(idxMagic > 0, 'missing early allowSleepySendFrame magic packet call');
    assert.ok(idxSuper > 0, 'missing super.onNodeInit call');
    assert.ok(idxMagic < idxSuper, 'early first-pair magic packet must run before super.onNodeInit');
  });

  it('onOffWithDimReadback cancels stale dim readback when superseded by newer toggle', async () => {
    let releaseWait;
    let reads = 0;
    const capCalls = [];
    const ctx = {
      setCapabilityValue(cap, val) {
        capCalls.push([cap, val]);
        return Promise.resolve();
      },
      error() { /* noop */ },
    };
    const levelCluster = {
      async readAttributes() {
        reads += 1;
        return { currentLevel: 200 };
      },
    };
    const wait = () => new Promise((resolve) => { releaseWait = resolve; });

    await onOffWithDimReadback(ctx, true, async () => 'on', levelCluster, wait);
    // Rapidly toggle OFF before the 1s readback timer fires
    await onOffWithDimReadback(ctx, false, async () => 'off', levelCluster, wait);
    if (releaseWait) { releaseWait(); }
    await new Promise((r) => setTimeout(r, 20));

    assert.strictEqual(reads, 0, 'stale ON readback must not read currentLevel after OFF');
    assert.deepStrictEqual(capCalls, [['dim', 0]]);
  });

  it('TuyaZigBeeLightDevice.changeOnOff serializes and coalesces rapid toggles (latest-wins)', async () => {
    const proto = TuyaZigBeeLightDevice.prototype;

    const sent = [];
    const resolvers = [];
    let inFlight = 0;
    let maxConcurrent = 0;

    const fakeDev = {
      log() { /* noop */ },
      error() { /* noop */ },
      markAppCommand() { /* noop */ },
      setCapabilityValue() { return Promise.resolve(); },
      onOffCluster: {
        setOn() {
          inFlight += 1;
          maxConcurrent = Math.max(maxConcurrent, inFlight);
          sent.push('on');
          return new Promise((resolve) => {
            resolvers.push(() => { inFlight -= 1; resolve('on-ok'); });
          });
        },
        setOff() {
          inFlight += 1;
          maxConcurrent = Math.max(maxConcurrent, inFlight);
          sent.push('off');
          return new Promise((resolve) => {
            resolvers.push(() => { inFlight -= 1; resolve('off-ok'); });
          });
        },
      },
      levelControlCluster: {
        async readAttributes() { return { currentLevel: 128 }; },
      },
      changeOnOff: proto.changeOnOff,
    };

    // Fire 3 rapid toggles: OFF -> ON -> OFF while the first OFF is still in flight
    const p1 = fakeDev.changeOnOff(false);
    const p2 = fakeDev.changeOnOff(true);
    const p3 = fakeDev.changeOnOff(false);

    assert.strictEqual(sent.length, 1, 'only first command should be on the air immediately');
    assert.strictEqual(maxConcurrent, 1, 'never overlap concurrent onOff ZCL frames');

    // Finish first command -> should dispatch only the latest pending (false), coalescing p2
    resolvers.shift()();
    await p1;
    await p2;
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(sent.length, 2, 'coalesced intermediate toggle should not transmit');
    assert.deepStrictEqual(sent, ['off', 'off']);
    assert.strictEqual(maxConcurrent, 1);

    resolvers.shift()();
    await p3;
  });

  it('TuyaZigBeeLightDevice.readColorControlAttributes skips read on dim-only lights', async () => {
    let readCalled = false;
    const fakeDimOnly = {
      log() { /* noop */ },
      debug() { /* noop */ },
      error() { /* noop */ },
      hasCapability(cap) { return cap === 'onoff' || cap === 'dim'; },
      getClusterEndpoint() { return 1; },
      colorControlCluster: {
        readAttributes() {
          readCalled = true;
          return Promise.resolve({});
        },
      },
      readColorControlAttributes: TuyaZigBeeLightDevice.prototype.readColorControlAttributes,
    };
    await fakeDimOnly.readColorControlAttributes();
    assert.strictEqual(readCalled, false, 'dim-only light must not read colorControl attributes');
  });
});
