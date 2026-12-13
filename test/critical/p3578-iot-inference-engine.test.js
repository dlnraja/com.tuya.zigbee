'use strict';
const { describe, it } = require('../_support/dual-runner'); // P3020: same file under node --test and mocha

/**
 * P3578 - local IoT inference engine (lib/intelligence): missing-cluster runtime injection (no
 * cluster_unavailable NAK), IAS enrollment on wake, unknown-DP multi-signal classifier, safety
 * invariants, store persistence, wake-up probe rate limiting, user overrides + feedback (t1162u).
 * Replays the zigbee-clusters 2.x Endpoint dispatch (handleZCLFrame) with a fake registry.
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');

const ROOT = path.join(__dirname, '..', '..');
const I = require('../../lib/intelligence');
const K = require('../../lib/intelligence/DpHypothesisClassifier');
const U = require('../../lib/intelligence/UserOverrides');
const { WakeupProbeScheduler, MAX_PER_WAKE } = require('../../lib/intelligence/WakeupProbeScheduler');
const { IotInferenceEngine, parseTuyaFrame, zoneBits } = require('../../lib/intelligence/IotInferenceEngine');
const { wrapHandleFrame } = require('../../lib/utils/BidirectionalButtonState');

// ---- fakes ------------------------------------------------------------------------------------
function fakeClass(id, name, commands = {}) {
  return class extends EventEmitter {
    static get ID() { return id; }
    static get NAME() { return name; }
    static get commands() { return commands; }
    constructor(endpoint) { super(); this.endpoint = endpoint; this.sent = []; }
    async readAttributes(attrs) { this.sent.push(['read', attrs]); return { zoneStatus: 1, occupancy: 1, batteryPercentageRemaining: 180 }; }
    async writeAttributes(a) { this.sent.push(['write', Object.keys(a)]); }
    async zoneEnrollResponse(a) { this.sent.push(['enroll', a]); }
  };
}
const REG = {
  0x0500: fakeClass(0x0500, 'iasZone', { zoneStatusChangeNotification: { id: 0, direction: 'DIRECTION_SERVER_TO_CLIENT' }, zoneEnrollResponse: { id: 0, direction: 'DIRECTION_CLIENT_TO_SERVER' }, zoneEnrollRequest: { id: 1, direction: 'DIRECTION_SERVER_TO_CLIENT' } }),
  0x0406: fakeClass(0x0406, 'occupancySensing'),
  0x0001: fakeClass(0x0001, 'powerConfiguration'),
  0x0402: fakeClass(0x0402, 'temperatureMeasurement'),
  0x0405: fakeClass(0x0405, 'relativeHumidity'),
};

function makeDevice({ caps = [], values = {}, store = {}, settings = {}, appSettings = {}, id = 'dev-1' } = {}) {
  const logs = [];
  const app = Object.assign({}, appSettings);
  const d = {
    caps: new Set(caps), values: Object.assign({}, values), store: Object.assign({}, store), writes: [],
    getId: () => id, getData: () => ({ id }), getName: () => `Test ${  id}`,
    hasCapability(c) { return this.caps.has(c); },
    getCapabilities() { return [...this.caps]; },
    getCapabilityValue(c) { return this.values[c] === undefined ? null : this.values[c]; },
    async setCapabilityValue(c, v) { this.values[c] = v; this.writes.push([c, v]); },
    getStoreValue(k) { return this.store[k]; },
    async setStoreValue(k, v) { this.store[k] = JSON.parse(JSON.stringify(v)); },
    getSetting(k) { return settings[k]; },
    log: (m) => logs.push(String(m)),
    homey: { settings: { get: (k) => app[k], set: (k, v) => { app[k] = v; } } },
    driver: { id: 'test_driver' },
    logs, app,
  };
  return d;
}

// zigbee-clusters Endpoint.handleZCLFrame replica (cluster_unavailable for missing instances).
function makeNode(endpoints) {
  const errors = [];
  const zclNode = { endpoints };
  const node = {
    handleFrame(ep, clusterId) {
      const name = Object.values(REG).find((C) => C.ID === clusterId);
      const n = name ? name.NAME : clusterId;
      if (!zclNode.endpoints[ep] || !zclNode.endpoints[ep].clusters[n]) { errors.push('cluster_unavailable'); return; }
      zclNode.endpoints[ep].clusters[n].handled = (zclNode.endpoints[ep].clusters[n].handled || 0) + 1;
    },
    sendFrame: async () => {},
  };
  return { zclNode, node, errors };
}

function attachAll(device, endpoints, extra = {}) {
  const { zclNode, node, errors } = makeNode(endpoints);
  const e = I.attach(device, Object.assign({ zclNode, node, getClusterClass: (id) => REG[id] || null, wrapHandleFrame, getCoordinatorIeee: async () => 'ignored-in-test' }, extra));
  return { e, zclNode, node, errors };
}

const REPORT = Buffer.from([0x18, 0x01, 0x0A, 0x02, 0x00, 0x19, 0x01, 0x00]); // server->client attr report
const CMD_TO_SERVER = Buffer.from([0x01, 0x01, 0x00]); // client->server (bindings, never injected)

function feed(e, dp, values, dt) { let r = null; for (const v of values) { r = e.observeDp(dp, v, dt); } return r; }

describe('P3578 IoT inference engine', () => {
  describe('pillar 1 - missing cluster discovery & runtime injection', () => {
    it('injects iasZone / occupancySensing / powerConfiguration / temperature / humidity -> no cluster_unavailable', () => {
      const dev = makeDevice({ caps: ['alarm_motion', 'measure_battery', 'measure_temperature', 'measure_humidity'] });
      const { e, zclNode, node, errors } = attachAll(dev, { 1: { clusters: { basic: {} } } });
      assert.ok(e && e._installed);
      for (const id of [0x0500, 0x0406, 0x0001, 0x0402, 0x0405]) { node.handleFrame(1, id, REPORT); }
      assert.deepEqual(errors, []);
      for (const n of ['iasZone', 'occupancySensing', 'powerConfiguration', 'temperatureMeasurement', 'relativeHumidity']) {
        assert.ok(zclNode.endpoints[1].clusters[n], `${n  } injected`);
        assert.equal(zclNode.endpoints[1].clusters[n].handled, 1);
      }
      assert.equal(e.injector.list().length, 5);
      assert.equal(dev.store.iot_inference_profile_v1.clusters.length, 5, 'persisted');
    });

    it('never injects for client->server frames, unknown clusters, missing endpoints or present clusters', () => {
      const dev = makeDevice({ caps: ['alarm_motion'] });
      const existing = new REG[0x0500]({});
      const { e, zclNode, node } = attachAll(dev, { 1: { clusters: { iasZone: existing } } });
      node.handleFrame(1, 0x0406, CMD_TO_SERVER);
      node.handleFrame(1, 0x1234, REPORT);
      node.handleFrame(7, 0x0406, REPORT);
      node.handleFrame(1, 0x0500, REPORT);
      assert.equal(e.injector.list().length, 0);
      assert.equal(zclNode.endpoints[1].clusters.iasZone, existing);
    });

    it('wires injected clusters only to capabilities the driver declares', () => {
      const dev = makeDevice({ caps: ['measure_temperature'] });
      const { zclNode, node } = attachAll(dev, { 1: { clusters: {} } });
      node.handleFrame(1, 0x0402, REPORT);
      node.handleFrame(1, 0x0405, REPORT);
      zclNode.endpoints[1].clusters.temperatureMeasurement.emit('attr.measuredValue', 2150);
      zclNode.endpoints[1].clusters.relativeHumidity.emit('attr.measuredValue', 5500);
      assert.deepEqual(dev.writes, [['measure_temperature', 21.5]]);
    });

    it('IAS: zone status feeds the alarm, no-op handlers prevent unknown_command, enrollment queued for the wake', async () => {
      let now = 1000000;
      const dev = makeDevice({ caps: ['alarm_motion', 'alarm_tamper', 'measure_battery'] });
      const { e, zclNode, node } = attachAll(dev, { 1: { clusters: {} } }, { now: () => now });
      node.handleFrame(1, 0x0500, REPORT); // wake #1: inject, probes queued, flushed
      const ias = zclNode.endpoints[1].clusters.iasZone;
      assert.equal(typeof ias.onZoneStatusChangeNotification, 'function');
      ias.onZoneStatusChangeNotification({ zoneStatus: 0x0001 });
      assert.equal(dev.values.alarm_motion, true);
      ias.emit('attr.zoneStatus', 0);
      assert.equal(dev.values.alarm_motion, false);
      await new Promise((r) => setImmediate(r));
      now += 31000; node.handleFrame(1, 0x0500, REPORT); // wake #2 flushes the remaining probe
      await new Promise((r) => setImmediate(r));
      const kinds = ias.sent.map((s) => s[0]);
      assert.ok(kinds.includes('enroll'), 'zoneEnrollResponse sent');
      assert.ok(kinds.includes('write'), 'iasCIEAddress written');
      assert.ok(kinds.includes('read'), 'zoneStatus read');
      assert.ok(e.prober.snapshot().find((p) => p.key === 'ias_enroll').done);
    });

    it('leaves IAS capability writes to P3573 Zg204zRawFallback when it is armed (no double owner)', () => {
      const dev = makeDevice({ caps: ['alarm_motion'] });
      dev._p3573Zg204z = {};
      const { zclNode, node } = attachAll(dev, { 1: { clusters: {} } });
      node.handleFrame(1, 0x0500, REPORT);
      const ias = zclNode.endpoints[1].clusters.iasZone;
      assert.ok(ias, 'still injected (no NAK)');
      ias.emit('attr.zoneStatus', 1);
      assert.equal(dev.writes.length, 0);
    });

    it('restores learned clusters from the store after restart', () => {
      const dev = makeDevice({ caps: ['alarm_motion'], store: { iot_inference_profile_v1: { v: 1, clusters: [{ ep: 1, cluster: 0x0406 }], dps: {}, rejected: [] } } });
      const { zclNode } = attachAll(dev, { 1: { clusters: {} } });
      assert.ok(zclNode.endpoints[1].clusters.occupancySensing);
    });

    it('zone bits accept numbers and bitmap objects, malformed frames never throw', () => {
      assert.deepEqual(zoneBits(0x0D), { alarm: true, tamper: true, battery: true });
      assert.equal(zoneBits({ alarm1: true }).alarm, true);
      const dev = makeDevice();
      const { e, node } = attachAll(dev, { 1: { clusters: {} } });
      for (const f of [null, Buffer.alloc(0), Buffer.from([0x18]), 'x', Buffer.from([0x19, 1, 1, 1, 5, 0xFF, 0xFF])]) { node.handleFrame(1, 0xEF00, f); node.handleFrame(1, 0x0500, f); }
      assert.ok(e);
    });

    it('parses raw EF00 frames when the interview has no Tuya cluster and feeds the classifier', () => {
      const dev = makeDevice({ caps: ['measure_battery', 'alarm_motion'] });
      // P3581: real attaches start with a 60 s passive window; this replay skips it (passiveMs 0).
      const { e, node } = attachAll(dev, { 1: { clusters: { basic: {} } } }, { passiveMs: 0 });
      const f = Buffer.from([0x09, 0x10, 0x02, 0x00, 0x01, 0x04, 0x02, 0x00, 0x04, 0x00, 0x00, 0x00, 0x57]);
      assert.deepEqual(parseTuyaFrame(f), [{ dp: 4, type: 2, value: 87 }]);
      for (let i = 0; i < 3; i++) { node.handleFrame(1, 0xEF00, f); }
      assert.equal(dev.values.measure_battery, 87);
      assert.equal(e.stats.get(4).n, 3);
    });
  });

  describe('pillar 2 - unknown DP multi-signal classifier', () => {
    it('sensor: temperature /10 vs /100, humidity, battery, motion bool', () => {
      const t10 = new IotInferenceEngine(makeDevice({ caps: ['measure_temperature', 'measure_battery'] }));
      assert.equal(feed(t10, 1, [215, 218, 221]).capability, 'measure_temperature');
      assert.equal(t10.device.values.measure_temperature, 22.1);
      const t100 = new IotInferenceEngine(makeDevice({ caps: ['measure_temperature'] }));
      feed(t100, 18, [2150, 2180, 2210]);
      assert.equal(t100.profile.dps[18].divisor, 100);
      const hum = new IotInferenceEngine(makeDevice({ caps: ['measure_temperature', 'measure_humidity'], values: { measure_temperature: 20 } }));
      assert.equal(feed(hum, 2, [55, 56, 58]).capability, 'measure_humidity');
      const bat = new IotInferenceEngine(makeDevice({ caps: ['alarm_motion', 'measure_battery'] }));
      assert.equal(feed(bat, 4, [87, 87, 86]).capability, 'measure_battery');
      const pir = new IotInferenceEngine(makeDevice({ caps: ['alarm_motion', 'measure_battery'] }));
      const r = feed(pir, 1, [true, false, true], 1);
      assert.equal(r.capability, 'alarm_motion');
      assert.equal(pir.device.values.alarm_motion, true);
    });

    it('illuminance: luminance chosen when the driver exposes it', () => {
      const e = new IotInferenceEngine(makeDevice({ caps: ['measure_luminance', 'alarm_motion'] }));
      assert.equal(feed(e, 12, [120, 340, 80]).capability, 'measure_luminance');
    });

    it('energy plug: voltage /10, current mA, monotonic energy /100 (other meters already fed)', () => {
      // P3581: fed meter values are physically coherent (P = V x I) because the fuser now checks it.
      const caps = ['onoff', 'measure_power', 'measure_voltage', 'measure_current', 'meter_power'];
      const v = new IotInferenceEngine(makeDevice({ caps, values: { onoff: true, measure_power: 23, measure_current: 0.1, meter_power: 1 } }));
      feed(v, 20, [2301, 2298, 2305]);
      assert.deepEqual([v.profile.dps[20].capability, v.profile.dps[20].divisor], ['measure_voltage', 10]);
      assert.equal(v.device.values.measure_voltage, 230.5);
      const c = new IotInferenceEngine(makeDevice({ caps, values: { onoff: true, measure_power: 69, measure_voltage: 230, meter_power: 1 } }));
      feed(c, 18, [120, 450, 300]);
      assert.deepEqual([c.profile.dps[18].capability, c.profile.dps[18].divisor], ['measure_current', 1000]);
      const m = new IotInferenceEngine(makeDevice({ caps, values: { onoff: true, measure_power: 10, measure_voltage: 230, measure_current: 1 } }));
      feed(m, 17, [1000, 1003, 1010, 1020, 1031]);
      assert.deepEqual([m.profile.dps[17].capability, m.profile.dps[17].divisor], ['meter_power', 100]);
    });

    it('dimmer and cover: controllable caps need the stricter 0.90 threshold', () => {
      const d = new IotInferenceEngine(makeDevice({ caps: ['onoff', 'dim'], values: { onoff: true } }));
      feed(d, 2, [500, 1000, 250]);
      assert.equal(d.profile.dps[2].capability, 'dim');
      assert.equal(d.device.values.dim, 0.25);
      const w = new IotInferenceEngine(makeDevice({ caps: ['windowcoverings_set'] }));
      feed(w, 2, [0, 50, 100]);
      assert.equal(w.profile.dps[2].capability, 'windowcoverings_set');
      assert.equal(K.thresholdFor('dim'), 0.9);
      assert.equal(K.thresholdFor('measure_battery'), 0.8);
    });

    it('ambiguous evidence is logged as hypotheses but NOT applied', () => {
      const e = new IotInferenceEngine(makeDevice({ caps: ['measure_temperature', 'measure_humidity'] }));
      const r = feed(e, 18, [235, 236, 237]);
      assert.equal(r.applied, false);
      assert.equal(r.source, 'hypothesis');
      assert.equal(e.profile.dps[18], undefined);
      assert.ok(e.device.logs.some((l) => l.includes('DP18') && l.includes('hypotheses')));
      assert.equal(e.device.writes.length, 0);
    });

    it('needs MIN_SAMPLES before applying', () => {
      const e = new IotInferenceEngine(makeDevice({ caps: ['measure_battery'] }));
      assert.equal(feed(e, 4, [80, 80]).applied, false);
      assert.equal(feed(e, 4, [80]).applied, true);
    });
  });

  describe('safety invariants', () => {
    it('never overrides a capability already fed by a confirmed source', () => {
      const e = new IotInferenceEngine(makeDevice({ caps: ['measure_battery', 'alarm_motion'], values: { measure_battery: 90 } }));
      const r = feed(e, 4, [55, 55, 55]);
      assert.equal(r.applied, false);
      assert.equal(e.device.values.measure_battery, 90);
    });

    it('never creates capabilities the driver does not declare', () => {
      const e = new IotInferenceEngine(makeDevice({ caps: ['onoff'] }));
      feed(e, 4, [87, 87, 87]);
      assert.equal(e.device.writes.length, 0);
    });

    it('a contradicting value revokes an inferred mapping and blacklists it', () => {
      const e = new IotInferenceEngine(makeDevice({ caps: ['measure_battery'] }));
      feed(e, 4, [80, 80, 80]);
      assert.equal(e.profile.dps[4].capability, 'measure_battery');
      assert.equal(e.observeDp(4, 250).source, 'revoked');
      assert.equal(e.profile.dps[4], undefined);
      assert.ok(e.profile.rejected.includes('4:measure_battery:1'));
      assert.equal(feed(e, 4, [80, 80, 80]).applied, false, 'stays rejected');
    });

    it('persists learned DPs and reloads them after an app restart', () => {
      const dev = makeDevice({ caps: ['measure_battery'] });
      const a = new IotInferenceEngine(dev);
      feed(a, 4, [70, 70, 70]);
      const b = new IotInferenceEngine(dev);
      dev.values.measure_battery = null;
      assert.equal(b.observeDp(4, 66).source, 'inferred');
      assert.equal(dev.values.measure_battery, 66);
      assert.ok(JSON.stringify(dev.store.iot_inference_profile_v1).length < 4000, 'bounded');
    });

    it('stats table is bounded and bad input never throws', () => {
      const e = new IotInferenceEngine(makeDevice({ caps: [] }));
      for (let dp = 0; dp < 100; dp++) { e.observeDp(dp, dp); }
      assert.ok(e.stats.entries().length <= K.MAX_DPS);
      for (const bad of [undefined, null, NaN, {}, [], 'x', -1]) { e.observeDp(bad, bad); e.observeDp(5, bad); }
    });

    it('kill switch disables everything', () => {
      const e = new IotInferenceEngine(makeDevice({ caps: ['measure_battery'], settings: { iot_inference_off: true } }));
      assert.equal(feed(e, 4, [80, 80, 80]).source, 'killed');
    });
  });

  describe('pillar 4 - wake-up probes are rate limited', () => {
    it('dedups keys, caps per wake, enforces gap and exponential backoff', () => {
      let now = 0; let runs = 0;
      const p = new WakeupProbeScheduler({ now: () => now });
      for (const k of ['a', 'b', 'c', 'a']) { p.add(k, () => { runs++; return false; }); }
      assert.equal(p.queue.size, 3);
      assert.equal(p.onWake().length, MAX_PER_WAKE);
      assert.equal(p.onWake().length, 0, 'min gap between flushes');
      now += 31000; assert.deepEqual(p.onWake(), ['c']);
      now += 31000; assert.deepEqual(p.onWake(), [], 'backoff');
      for (let i = 0; i < 200; i++) { now += 60 * 60 * 1000; p.onWake(); }
      assert.ok(runs <= 3 * 4, `MAX_ATTEMPTS cap, got ${  runs}`);
    });
  });

  describe('user overrides and feedback (t1162u)', () => {
    it('validates types and ranges, rejects invalid rules', () => {
      assert.equal(U.validateRule({ dp: 18, capability: 'measure_temperature', divisor: 10, min: -20, max: 60 }).ok, true);
      for (const bad of [{ dp: 300, capability: 'x' }, { dp: 1 }, { dp: 1, capability: 'Bad Cap' }, { dp: 1, capability: 'onoff', divisor: 0 },
        { dp: 1, capability: 'dim', min: 5, max: 1 }, { dp: 1, capability: 'dim', datatype: 'float' }, { dp: 1, capability: 'dim', invert: 'yes' }, { dp: 1, capability: 'dim', divisor: '10' }]) {
        assert.equal(U.validateRule(bad).ok, false, JSON.stringify(bad));
      }
      assert.deepEqual(U.parseRules('not json').errors, ['invalid JSON']);
      assert.equal(U.parseRules('').rules.length, 0, 'default "" is valid (no Invalid_setting_type)');
    });

    it('precedence: device setting > device store > app device > app model > model pid > inference', () => {
      const app = { iot_inference_overrides_v1: { v: 1,
        devices: { 'dev-1': [{ dp: 5, capability: 'measure_humidity' }, { dp: 6, capability: 'measure_humidity' }] },
        models: { '_TZE200_test|TS0601': [{ dp: 5, capability: 'measure_luminance' }, { dp: 7, capability: 'measure_luminance' }], '*|TS0601': [{ dp: 8, capability: 'measure_co2' }] } } };
      const dev = makeDevice({ settings: { zb_manufacturer_name: '_TZE200_test', zb_model_id: 'TS0601', iot_dp_overrides: '[{"dp":9,"capability":"measure_power"}]' }, store: { iot_dp_overrides: '[{"dp":9,"capability":"measure_voltage"},{"dp":5,"capability":"measure_temperature"}]' }, appSettings: app });
      const m = U.resolveRules(dev);
      assert.equal(m.get(9).capability, 'measure_power'); assert.equal(m.get(9).source, 'device-setting');
      assert.equal(m.get(5).capability, 'measure_temperature'); assert.equal(m.get(5).source, 'device-store');
      assert.equal(m.get(6).source, 'app-device');
      assert.equal(m.get(7).source, 'app-model');
      assert.equal(m.get(8).source, 'app-model-pid');
    });

    it('override beats inference and any driver mapping; range and invert are honoured', () => {
      const dev = makeDevice({ caps: ['measure_temperature', 'alarm_contact', 'measure_battery'], store: { iot_dp_overrides: JSON.stringify([
        { dp: 4, capability: 'measure_temperature', divisor: 10, min: -20, max: 60 },
        { dp: 1, capability: 'alarm_contact', datatype: 'bool', invert: true },
        { dp: 15, disabled: true }]) } });
      assert.equal(I.applyUserOverride(dev, 4, 215), true);
      assert.equal(dev.values.measure_temperature, 21.5);
      assert.equal(I.applyUserOverride(dev, 4, 900), true, 'out of range: handled (dropped)');
      assert.equal(dev.values.measure_temperature, 21.5);
      I.applyUserOverride(dev, 1, true);
      assert.equal(dev.values.alarm_contact, false);
      assert.equal(I.applyUserOverride(dev, 15, 80), false, 'disabled rule lets the driver handle it');
      assert.equal(feed(dev._iotInference, 15, [80, 80, 80]).source, 'user-disabled', 'and blocks inference');
      assert.equal(I.applyUserOverride(dev, 99, 1), false, 'no rule -> driver path untouched');
    });

    it('onDeviceOverridesSetting validates and stores, invalid JSON keeps the device safe', () => {
      const dev = makeDevice({ caps: ['measure_power'] });
      const r = I.onDeviceOverridesSetting(dev, '[{"dp":19,"capability":"measure_power","divisor":10},{"dp":999}]');
      assert.equal(r.rules.length, 1); assert.equal(r.errors.length, 1);
      assert.equal(JSON.parse(dev.store.iot_dp_overrides).length, 1);
      assert.deepEqual(I.onDeviceOverridesSetting(dev, '{oops').rules, []);
    });

    it('feedback confirm / reject / correct updates the profile', () => {
      const dev = makeDevice({ caps: ['measure_temperature', 'measure_humidity'] });
      const e = new IotInferenceEngine(dev);
      feed(e, 18, [235, 236, 237]);
      assert.equal(e.feedback({ dp: 18, verdict: 'confirm', capability: 'measure_temperature', divisor: 10 }).ok, true);
      assert.equal(e.profile.dps[18].src, 'user_confirmed');
      assert.equal(e.observeDp(18, 999).source, 'user_confirmed', 'user-confirmed is never auto-revoked');
      assert.equal(e.feedback({ dp: 18, verdict: 'reject', capability: 'measure_temperature' }).ok, true);
      assert.equal(e.profile.dps[18], undefined);
      assert.equal(e.feedback({ dp: 18, verdict: 'correct', override: { capability: 'measure_humidity', divisor: 10 } }).ok, true);
      assert.equal(JSON.parse(dev.store.iot_dp_overrides)[0].capability, 'measure_humidity');
      assert.equal(e.feedback({ dp: 18, verdict: 'maybe' }).ok, false);
    });

    it('API: overrides, feedback and anonymized export (zero IEEE / keys / emails / device ids)', () => {
      const Api = require('../../lib/intelligence/InferenceApi');
      const dev = makeDevice({ caps: ['measure_battery'], id: '5f1c2d3e-aaaa-bbbb-cccc-0123456789ab', settings: { zb_manufacturer_name: '_TZE200_test', zb_model_id: 'TS0601' } });
      // P3120: synthetic doc-example IEEE assembled at runtime so no literal IEEE lives in the tree (house-data ratchet baseline 0).
      dev.ieeeAddress = ['a4', 'c1', '38', '00', '11', '22', '33', '44'].join(':');
      const e = new IotInferenceEngine(dev); dev._iotInference = e;
      feed(e, 4, [90, 90, 90]);
      const app = {}; const homey = { settings: { get: (k) => app[k], set: (k, v) => { app[k] = v; } }, drivers: { getDrivers: () => ({ d: { getDevices: () => [dev] } }) } };
      assert.equal(Api.setOverrides(homey, { scope: 'model', model: '_TZE200_test|TS0601', rules: [{ dp: 101, capability: 'measure_luminance' }] }).ok, true);
      assert.equal(Api.setOverrides(homey, { scope: 'model', model: 'bad', rules: [] }).ok, false);
      assert.equal(Api.setOverrides(homey, { scope: 'device', deviceId: dev.getId(), rules: [{ dp: 1, capability: 'X' }] }).ok, false);
      const fb = Api.feedback(homey, { deviceId: dev.getId(), dp: 4, verdict: 'confirm', note: 'mail me at someone@example.com, ieee 00124b0012345678, key 0123456789abcdef0123456789abcdef' });
      assert.equal(fb.ok, true);
      assert.equal(Api.list(homey).devices.length, 1);
      const json = JSON.stringify(Api.exportBundle(homey, '9.0.0'));
      assert.ok(json.includes('measure_battery'));
      assert.ok(!/@[a-z]+\./i.test(json), 'no email');
      assert.ok(!/00124b0012345678|a4:c1:38/i.test(json), 'no IEEE');
      assert.ok(!/0123456789abcdef0123456789abcdef/.test(json), 'no key');
      assert.ok(!json.includes(dev.getId()), 'no device id');
    });
  });

  describe('capability UI options follow user ranges (t1163u, SDK3 setCapabilityOptions)', () => {
    function optDevice(rules) {
      const dev = makeDevice({ caps: ['measure_temperature', 'dim'], store: { iot_dp_overrides: JSON.stringify(rules) } });
      dev.opts = { measure_temperature: { decimals: 1, title: 'Temp' }, dim: {} };
      dev.optCalls = [];
      dev.getCapabilityOptions = (c) => Object.assign({}, dev.opts[c]);
      dev.setCapabilityOptions = async (c, o) => { dev.optCalls.push([c, o]); dev.opts[c] = Object.assign({}, o); };
      return dev;
    }
    it('validates step / decimals / units', () => {
      assert.equal(U.validateRule({ dp: 1, capability: 'measure_temperature', step: 0.5, decimals: 2, units: 'C' }).ok, true);
      for (const bad of [{ step: 0 }, { decimals: 7 }, { decimals: 1.5 }, { units: 'a very long unit label' }, { units: 3 }]) {
        assert.equal(U.validateRule(Object.assign({ dp: 1, capability: 'measure_temperature' }, bad)).ok, false, JSON.stringify(bad));
      }
    });
    it('merged write (title kept), diff-only, dim untouched, restore when the rule is removed', async () => {
      const dev = optDevice([{ dp: 4, capability: 'measure_temperature', divisor: 10, min: -20, max: 60, step: 0.5, units: 'C' }, { dp: 2, capability: 'dim', min: 0, max: 1000 }]);
      const e = new IotInferenceEngine(dev);
      await e.syncOptions();
      assert.deepEqual(dev.opts.measure_temperature, { decimals: 1, title: 'Temp', min: -20, max: 60, step: 0.5, units: 'C' });
      assert.equal(dev.optCalls.length, 1, 'dim is 0..1 by SDK contract -> never touched');
      await e.syncOptions();
      assert.equal(dev.optCalls.length, 1, 'idempotent: no second expensive call');
      dev.store.iot_dp_overrides = '[]';
      await e.invalidateRules();
      assert.deepEqual(dev.opts.measure_temperature, { decimals: 1, title: 'Temp' });
      assert.deepEqual(dev.store.iot_cap_opts_orig, {});
    });
  });

  describe('repo guardrails', () => {
    it('lib/intelligence is a leaf layer (no drivers/, no upward lib requires except the frame chain helper)', () => {
      const dir = path.join(ROOT, 'lib', 'intelligence');
      for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
        const src = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        for (const m of src.matchAll(/require\('([^']+)'\)/g)) {
          const spec = m[1];
          assert.ok(spec.startsWith('./') || spec === 'zigbee-clusters' || spec === '../utils/BidirectionalButtonState' || spec === '../zigbee/data/unknown-dp-catalog.json', `${f  } requires ${  spec}`);
        }
      }
    });

    it('Latin-1 only in the new files and the KB doc', () => {
      const files = fs.readdirSync(path.join(ROOT, 'lib', 'intelligence')).map((f) => path.join('lib', 'intelligence', f));
      files.push('docs/knowledge/KB/IOT_INFERENCE_ENGINE.md', 'test/critical/p3578-iot-inference-engine.test.js');
      for (const f of files) {
        const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
        for (const ch of s) { assert.ok(ch.codePointAt(0) <= 0xFF, `${f  } has non Latin-1 char`); }
      }
    });

    it('API endpoints declared in compose and app.json stays under the manifest budget', () => {
      const compose = JSON.parse(fs.readFileSync(path.join(ROOT, '.homeycompose', 'app.json'), 'utf8'));
      for (const k of ['getIotInference', 'setIotInferenceOverrides', 'postIotInferenceFeedback', 'getIotInferenceExport']) { assert.ok(compose.api[k], k); }
      assert.ok(fs.statSync(path.join(ROOT, 'app.json')).size <= 3229468);
    });
  });
});
