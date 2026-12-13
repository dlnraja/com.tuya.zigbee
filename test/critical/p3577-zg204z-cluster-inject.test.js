'use strict';
const { describe, it } = require('../_support/dual-runner'); // P3020: same file under node --test and mocha

/**
 * P3577 - HOBEIAN ZG-204Z: zigbee-clusters NACKed every motion frame because the presence_sensor_radar
 * manifest only exposes basic + tuya on EP1 (Athom docs: only manifest clusters exist on ZCLNode).
 * Replay with the REAL zigbee-clusters ZCLNode: before injection an IAS Zone Status Change Notification
 * gets a FAILURE Default Response ('cluster_unavailable'); after injection it reaches the P3562-style
 * callback, the enroll request is answered once, battery reports are applied.
 * Sources: Z2M hobeian.ts ZG-204Z (Koenkk), deCONZ hobeian_ZG-204Z (dresden-elektronik, Gold),
 * zigbee-clusters lib/Endpoint.js handleZCLFrame (Athom).
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const INJ = require('../../lib/zigbee/Zg204zClusterInject');
const RAW = require('../../lib/zigbee/Zg204zRawFallback');
const { ZCLNode } = require('zigbee-clusters');

const CFG = { configName: 'HOBEIAN_ZG204Z', modelId: 'ZG-204Z', pirOnly: true, dpMap: {} };

function makeEnv() {
  const sent = [];
  const logs = [];
  const caps = {};
  const motions = [];
  const node = {
    endpointDescriptors: [{ endpointId: 1, inputClusters: [0x0000, 0xEF00], outputClusters: [] }],
    sendFrame: async (ep, cluster, buf) => { sent.push({ ep, cluster, buf: Buffer.from(buf) }); },
  };
  const zclNode = new ZCLNode(node);
  const device = {
    node,
    log: (...a) => logs.push(a.join(' ')),
    hasCapability: (c) => ['alarm_motion', 'alarm_human', 'measure_battery'].includes(c),
    safeSetCapabilityValue: async (c, v) => { caps[c] = v; },
    _handleMotionWithHoldoff: (m) => { motions.push(m); caps.alarm_motion = m; },
  };
  return { sent, logs, caps, motions, node, zclNode, device };
}

// IAS Zone Status Change Notification, server->client, cluster specific: zoneStatus alarm1
const notify = (zs) => Buffer.from([0x09, 0x21, 0x00, zs & 0xFF, (zs >> 8) & 0xFF, 0x00, 0x00, 0x00, 0x00]);
const flush = () => new Promise((r) => setTimeout(r, 20));

describe('P3577 ZG-204Z runtime cluster injection (forum 140352 #2307 / #2313)', () => {
  it('baseline replay: without injection zigbee-clusters NACKs the IAS notification (root cause)', async () => {
    const env = makeEnv();
    await env.node.handleFrame(1, 0x0500, notify(0x0001), {});
    await flush();
    const rsp = env.sent.find((s) => s.cluster === 0x0500);
    assert.ok(rsp, 'a default response is sent');
    assert.equal(rsp.buf[2], 0x0B, 'Default Response command');
    assert.notEqual(rsp.buf[rsp.buf.length - 1], 0x00, 'status is a failure, not SUCCESS');
  });

  it('injects 0x0500 / 0x0406 / 0x0001 only for the exact HOBEIAN_ZG204Z config', () => {
    const env = makeEnv();
    assert.deepEqual(INJ.injectZg204zClusters(env.device, env.zclNode, { configName: 'HOBEIAN_ZG204ZM' }), []);
    assert.equal(env.zclNode.endpoints[1].clusters.iasZone, undefined);
    const ids = INJ.injectZg204zClusters(env.device, env.zclNode, CFG);
    assert.deepEqual(ids, [0x0500, 0x0406, 0x0001]);
    const c = env.zclNode.endpoints[1].clusters;
    assert.ok(c.iasZone && c.occupancySensing && c.powerConfiguration && c.basic);
    assert.equal(c.iasZone._p3577Injected, true);
  });

  it('never replaces a real interview cluster instance', () => {
    const env = makeEnv();
    const real = { real: true };
    env.zclNode.endpoints[1].clusters.iasZone = real;
    const ids = INJ.injectZg204zClusters(env.device, env.zclNode, CFG);
    assert.ok(!ids.includes(0x0500));
    assert.equal(env.zclNode.endpoints[1].clusters.iasZone, real);
  });

  it('after injection the notification reaches onZoneStatusChangeNotification and is not NACKed', async () => {
    const env = makeEnv();
    INJ.injectZg204zClusters(env.device, env.zclNode, CFG);
    const seen = [];
    env.zclNode.endpoints[1].clusters.iasZone.onZoneStatusChangeNotification = (p) => { seen.push(p); };
    await env.node.handleFrame(1, 0x0500, notify(0x0001), {});
    await flush();
    assert.equal(seen.length, 1);
    assert.equal(seen[0].zoneStatus.alarm1, true);
    const nack = env.sent.find((s) => s.cluster === 0x0500 && s.buf[2] === 0x0B && s.buf[s.buf.length - 1] !== 0x00);
    assert.equal(nack, undefined, 'no failure default response anymore');
  });

  it('enroll request is answered once with zoneEnrollResponse (cluster path)', async () => {
    const env = makeEnv();
    INJ.injectZg204zClusters(env.device, env.zclNode, CFG);
    assert.equal(INJ.wireZg204zClusters(env.device, env.zclNode, CFG), true);
    assert.equal(INJ.wireZg204zClusters(env.device, env.zclNode, CFG), false, 'idempotent');
    // Zone Enroll Request: zoneType motionSensor 0x000d, manufacturerCode 0
    await env.node.handleFrame(1, 0x0500, Buffer.from([0x09, 0x22, 0x01, 0x0D, 0x00, 0x00, 0x00]), {});
    await flush();
    const er = env.sent.filter((s) => s.cluster === 0x0500 && (s.buf[0] & 0x03) === 0x01 && s.buf[2] === 0x00);
    assert.equal(er.length, 1, 'exactly one enroll response');
    assert.equal(er[0].buf[er[0].buf.length - 2], 0x00, 'enrollResponseCode success');
  });

  it('enroll request is not answered twice when the P3573 raw tap answered first', async () => {
    const env = makeEnv();
    INJ.injectZg204zClusters(env.device, env.zclNode, CFG);
    INJ.wireZg204zClusters(env.device, env.zclNode, CFG);
    const ctl = new RAW.Zg204zRawFallback(env.device, env.zclNode);
    assert.equal(ctl.missing.ias, true, 'injected instance is not proof of a real interview cluster');
    ctl.apply({ kind: 'enroll_request', tsn: 5, source: 'ias-enroll' }, 1);
    await env.zclNode.endpoints[1].clusters.iasZone.onZoneEnrollRequest({});
    await flush();
    const er = env.sent.filter((s) => s.cluster === 0x0500 && (s.buf[0] & 0x03) === 0x01 && s.buf[2] === 0x00);
    assert.equal(er.length, 1);
  });

  it('battery attribute reports from the injected powerConfiguration are applied', async () => {
    const env = makeEnv();
    INJ.injectZg204zClusters(env.device, env.zclNode, CFG);
    INJ.wireZg204zClusters(env.device, env.zclNode, CFG);
    // Report Attributes 0x0021 uint8 = 180 -> 90 %
    await env.node.handleFrame(1, 0x0001, Buffer.from([0x18, 0x23, 0x0A, 0x21, 0x00, 0x20, 0xB4]), {});
    await flush();
    assert.equal(env.caps.measure_battery, 90);
  });

  it('PIR phantoms: distance always, luminance only when never fed, nothing for radar configs', () => {
    assert.equal(INJ.zg204zPhantomCap(CFG, 'measure_luminance.distance', 2), true);
    assert.equal(INJ.zg204zPhantomCap(CFG, 'measure_luminance', null), true);
    assert.equal(INJ.zg204zPhantomCap(CFG, 'measure_luminance', 12), false);
    assert.equal(INJ.zg204zPhantomCap(CFG, 'alarm_motion', null), false);
    assert.equal(INJ.zg204zPhantomCap({ configName: 'HOBEIAN_ZG204ZM' }, 'measure_luminance.distance', null), false);
  });

  it('manifest EP1 stays [0, 61184] (subset rule P2336) and the hook runs before P3562 binding', () => {
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const d = app.drivers.find((x) => x.id === 'presence_sensor_radar');
    assert.deepEqual(d.zigbee.endpoints['1'].clusters, [0, 61184]);
    const src = fs.readFileSync(path.join(ROOT, 'drivers/presence_sensor_radar/device.js'), 'utf8');
    const iHook = src.indexOf('p3577.injectZg204zClusters(this, zclNode');
    const iBind = src.indexOf('this._setupRadarClusterBinding(zclNode);');
    assert.ok(iHook > 0 && iHook < iBind, 'injection precedes P3562 wiring');
    const cfgSrc = fs.readFileSync(path.join(ROOT, 'drivers/presence_sensor_radar/configs.js'), 'utf8');
    assert.match(cfgSrc, /configName: 'HOBEIAN_ZG204Z',\n[^\n]*\n\s*pirOnly: true,/);
  });

  it('new files are Latin-1 only and carry no IEEE address', () => {
    for (const f of ['lib/zigbee/Zg204zClusterInject.js', 'test/critical/p3577-zg204z-cluster-inject.test.js']) {
      const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
      assert.ok(![...s].some((ch) => ch.charCodeAt(0) > 0xFF), f + ' Latin-1');
      assert.ok(!/\b[0-9a-f]{2}(:[0-9a-f]{2}){7}\b/i.test(s), f + ' no IEEE');
    }
  });
});

describe('P3577b every driver setting carries a type-correct default (Invalid_setting_type audit)', () => {
  it('app.json: label/text strings, number numeric in range, checkbox bool, dropdown value in values', () => {
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    const bad = [];
    const walk = (drv, items) => {
      for (const s of items || []) {
        if (s.type === 'group') { walk(drv, s.children); continue; }
        const v = s.value;
        const t = s.type;
        let ok = true;
        if (t === 'label' || t === 'text' || t === 'password' || t === 'textarea' || t === 'color') {ok = typeof v === 'string';}
        else if (t === 'number') {
          const a = s.attr || {};
          ok = typeof v === 'number' && Number.isFinite(v)
            && (a.min === undefined || v >= a.min) && (a.max === undefined || v <= a.max);
        } else if (t === 'checkbox') {ok = typeof v === 'boolean';}
        else if (t === 'dropdown' || t === 'radio') {ok = (s.values || []).some((x) => x.id === v);}
        if (!ok) {bad.push(drv + '.' + s.id + ' (' + t + ')');}
      }
    };
    for (const d of app.drivers) {walk(d.id, d.settings);}
    assert.deepEqual(bad, [], 'settings without a valid default: ' + bad.join(', '));
  });
});
