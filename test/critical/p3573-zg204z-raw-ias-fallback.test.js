'use strict';
const { describe, it } = require('../_support/dual-runner'); // P3020: same file under node --test and mocha

/**
 * P3573 - HOBEIAN ZG-204Z raw ZCL / EF00 fallback. Replays the Diagnostics Report of 2026-12-13
 * (v9.0.1695): EP1 interview with ONLY basic + tuya (no iasZone / occupancySensing / powerConfiguration),
 * "Cluster binding initiated (0 clusters)", empty DP table, settings logged "no DP mapping".
 * Sources: Z2M hobeian.ts ZG-204Z (IAS 0x0013 / 0xF001 uint8), deCONZ hobeian_ZG-204Z (DP2 / DP10, IAS alarm1),
 * Z2M + ZHA ZG-204ZL (DP1 trueFalse0, DP4 battery).
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const H = require('../../lib/zigbee/Zg204zRawFallback');

const CFG = { configName: 'HOBEIAN_ZG204Z', modelId: 'ZG-204Z', dpMap: {} };

function makeEnv() {
  const sent = [];
  const caps = {};
  const motions = [];
  const logs = [];
  const node = {
    rootCalls: 0,
    handleFrame() { this.rootCalls++; },
    sendFrame: async (ep, cluster, buf) => { sent.push({ ep, cluster, buf: Buffer.from(buf) }); },
  };
  const zclNode = { endpoints: { 1: { clusters: { basic: {}, tuya: {} } } } };
  const device = {
    node,
    log: (...a) => logs.push(a.join(' ')),
    hasCapability: (c) => ['alarm_motion', 'measure_battery', 'measure_luminance', 'alarm_human'].includes(c),
    safeSetCapabilityValue: async (c, v) => { caps[c] = v; },
    _handleMotionWithHoldoff: (m) => { motions.push(m); caps.alarm_motion = m; },
  };
  return { sent, caps, motions, logs, node, zclNode, device };
}

const flushMicro = () => new Promise((r) => setTimeout(r, 20));

describe('P3573 ZG-204Z raw IAS / ZCL / EF00 fallback (diag 2026-12-13 replay)', () => {
  it('installs only for the exact HOBEIAN_ZG204Z config and wraps node.handleFrame', () => {
    const env = makeEnv();
    assert.equal(H.installZg204zRawFallback(env.device, env.zclNode, { configName: 'HOBEIAN_ZG204ZL' }), null);
    const ctl = H.installZg204zRawFallback(env.device, env.zclNode, CFG);
    assert.ok(ctl, 'controller armed');
    assert.deepEqual(ctl.missing, { ias: true, occ: true, power: true, illum: true });
    env.node.handleFrame(1, 0x0000, Buffer.from([0x18, 0x01, 0x0A]));
    assert.equal(env.node.rootCalls, 1, 'original handleFrame still called (append-only chain)');
  });

  it('raw 0x0500 Zone Status Change Notification and zoneStatus report drive alarm_motion', async () => {
    const env = makeEnv();
    H.installZg204zRawFallback(env.device, env.zclNode, CFG);
    // cluster specific, server->client, cmd 0x00, zoneStatus 0x0001 (alarm1)
    env.node.handleFrame(1, 0x0500, Buffer.from([0x09, 0x10, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]));
    assert.equal(env.caps.alarm_motion, true);
    env.node.handleFrame(1, 0x0500, Buffer.from([0x09, 0x11, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]));
    assert.equal(env.caps.alarm_motion, false);
    // global report 0x0A, attr 0x0002 map16 0x19 = 0x0002 (alarm2)
    env.node.handleFrame(1, 0x0500, Buffer.from([0x18, 0x12, 0x0A, 0x02, 0x00, 0x19, 0x02, 0x00]));
    assert.equal(env.caps.alarm_motion, true);
    // read response 0x01 with status 0
    env.node.handleFrame(1, 0x0500, Buffer.from([0x18, 0x13, 0x01, 0x02, 0x00, 0x00, 0x19, 0x00, 0x00]));
    assert.equal(env.caps.alarm_motion, false);
    assert.ok(env.logs.some((l) => /\[ZG204Z\] P3573 raw RX cluster=0x0500 cmd=0x00/.test(l)), 'raw RX diag line');
    await flushMicro();
  });

  it('raw Zone Enroll Request is answered with a raw Zone Enroll Response', async () => {
    const env = makeEnv();
    const ctl = H.installZg204zRawFallback(env.device, env.zclNode, CFG);
    ctl.pending.delete('enroll');
    env.node.handleFrame(1, 0x0500, Buffer.from([0x09, 0x42, 0x01, 0x0D, 0x00, 0x00, 0x00]));
    await flushMicro();
    const rsp = env.sent.find((s) => s.cluster === 0x0500 && s.buf[2] === 0x00 && s.buf[1] === 0x42);
    assert.ok(rsp, 'enroll response sent with the request TSN');
    assert.deepEqual([...rsp.buf], [0x11, 0x42, 0x00, 0x00, 0x00]);
  });

  it('proactive enrollment on the first wake: enroll response even without a coordinator address', async () => {
    const env = makeEnv();
    H.installZg204zRawFallback(env.device, env.zclNode, CFG);
    env.node.handleFrame(1, 0x0000, Buffer.from([0x18, 0x01, 0x0A]));
    await flushMicro();
    assert.ok(env.sent.some((s) => s.cluster === 0x0500 && s.buf[0] === 0x11 && s.buf[2] === 0x00), 'enroll response');
    const cie = H.ieeeToLe('a1'.repeat(8));
    assert.equal(cie.length, 8);
    assert.equal(H.ieeeToLe('0'.repeat(16)), null, 'never write a zero CIE');
    const w = H.buildWriteAttributes(5, [{ attrId: 0x0010, type: 0xF0, value: cie }]);
    assert.deepEqual([...w.slice(0, 6)], [0x00, 5, 0x02, 0x10, 0x00, 0xF0]);
    assert.equal(w.length, 14);
  });

  it('raw 0x0406 occupancy, 0x0001 battery and 0x0400 illuminance fallbacks', () => {
    const env = makeEnv();
    H.installZg204zRawFallback(env.device, env.zclNode, CFG);
    env.node.handleFrame(1, 0x0406, Buffer.from([0x18, 0x20, 0x0A, 0x00, 0x00, 0x18, 0x01]));
    assert.equal(env.caps.alarm_motion, true);
    env.node.handleFrame(1, 0x0001, Buffer.from([0x18, 0x21, 0x0A, 0x21, 0x00, 0x20, 0xB4]));
    assert.equal(env.caps.measure_battery, 90);
    env.node.handleFrame(1, 0x0400, Buffer.from([0x18, 0x22, 0x0A, 0x00, 0x00, 0x21, 0x11, 0x27]));
    assert.equal(env.caps.measure_luminance, 10); // 10^((10001-1)/10000)
  });

  it('raw ZCL writes for sensitivity (0x0013) and keep time (0xF001) when iasZone is absent', async () => {
    const env = makeEnv();
    const ctl = H.installZg204zRawFallback(env.device, env.zclNode, CFG);
    ctl.pending.delete('enroll');
    const n = H.handleZg204zSettings(env.device, CFG, ['radar_sensitivity', 'departure_delay'],
      { radar_sensitivity: 9, departure_delay: 60 });
    assert.ok(n >= 2);
    await flushMicro();
    const sens = env.sent.find((s) => s.cluster === 0x0500 && s.buf[2] === 0x02 && s.buf.readUInt16LE(3) === 0x0013);
    const keep = env.sent.find((s) => s.cluster === 0x0500 && s.buf[2] === 0x02 && s.buf.readUInt16LE(3) === 0xF001);
    assert.ok(sens && keep, 'both raw writes sent');
    assert.equal(sens.buf[5], 0x20); assert.equal(sens.buf[6], 2, 'high');
    assert.equal(keep.buf[5], 0x20); assert.equal(keep.buf[6], 1, '60 s');
    // EF00 DP2 / DP10 (deCONZ) because the interview lists the tuya cluster
    const ef = env.sent.filter((s) => s.cluster === 0xEF00).map((s) => s.buf[5]);
    assert.ok(ef.includes(2) && ef.includes(10), 'deCONZ DP2 / DP10 writes');
    // echo clears the pending write
    env.node.handleFrame(1, 0x0500, Buffer.from([0x18, 0x30, 0x0A, 0x13, 0x00, 0x20, 0x02]));
    assert.equal(ctl.pending.has('sensitivity'), false);
  });

  it('EF00 DP1 fallback updates alarm_motion (enum 0 = motion, Z2M trueFalse0) and DP4 battery', () => {
    const env = makeEnv();
    H.installZg204zRawFallback(env.device, env.zclNode, CFG);
    env.node.handleFrame(1, 0xEF00, Buffer.from([0x09, 0x40, 0x02, 0x00, 0x07, 0x01, 0x04, 0x00, 0x01, 0x00]));
    assert.equal(env.caps.alarm_motion, true);
    env.node.handleFrame(1, 0xEF00, Buffer.from([0x09, 0x41, 0x02, 0x00, 0x08, 0x01, 0x04, 0x00, 0x01, 0x01]));
    assert.equal(env.caps.alarm_motion, false);
    env.node.handleFrame(1, 0xEF00, Buffer.from([0x09, 0x42, 0x02, 0x00, 0x09, 0x04, 0x02, 0x00, 0x04, 0x00, 0x00, 0x00, 0x4B]));
    assert.equal(env.caps.measure_battery, 75);
  });

  it('a complete interview keeps the P3562 zigbee-clusters path (raw IAS ignored)', () => {
    const env = makeEnv();
    env.zclNode.endpoints[1].clusters.iasZone = {};
    H.installZg204zRawFallback(env.device, env.zclNode, CFG);
    env.node.handleFrame(1, 0x0500, Buffer.from([0x09, 0x10, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]));
    assert.equal(env.caps.alarm_motion, undefined);
  });

  it('saving auto_unlock_occupied_on_empty never throws and queues no device write', () => {
    const env = makeEnv();
    H.installZg204zRawFallback(env.device, env.zclNode, CFG);
    assert.equal(H.handleZg204zSettings(env.device, CFG, ['auto_unlock_occupied_on_empty'], { auto_unlock_occupied_on_empty: true }), 0);
    assert.ok(env.logs.some((l) => /auto_unlock_occupied_on_empty saved \(Homey-side setting/.test(l)));
  });

  it('device.js wires the installer after the P3562 binding and in onSettings', () => {
    const src = fs.readFileSync(path.join(ROOT, 'drivers/presence_sensor_radar/device.js'), 'utf8');
    assert.ok(src.includes('installZg204zRawFallback(this, zclNode'));
    assert.ok(src.includes('handleZg204zSettings(this, config, changedKeys, newSettings)'));
    assert.ok(src.indexOf('this._setupRadarClusterBinding(zclNode);') < src.indexOf('installZg204zRawFallback(this, zclNode'));
  });
});
