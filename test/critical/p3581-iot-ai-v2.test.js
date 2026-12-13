'use strict';
const { describe, it } = require('../_support/dual-runner'); // P3020: same file under node --test and mocha

/**
 * P3581 - IoT AI v2 (lib/intelligence): catalogue sibling matching (tuya-local match_quality /
 * w35l3y similarity idea), Bayesian evidence fusion with physics + model-level user priors,
 * passive window + incoherence quarantine with auto-unmask (t1166u), live setCapabilityOptions,
 * user quarantine control, read-only provisioning and the anonymized Community Profile export.
 * Synthetic catalogue rows only (no manufacturerName / productId invented).
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { CatalogSimilarityMatcher, buildIndex } = require('../../lib/intelligence/CatalogSimilarityMatcher');
const { fuse, physicsLr } = require('../../lib/intelligence/BayesianEvidenceFuser');
const { IncoherenceGuard, PASSIVE_MS } = require('../../lib/intelligence/IncoherenceGuard');
const { IotInferenceEngine, MODEL_PRIORS_KEY } = require('../../lib/intelligence/IotInferenceEngine');
const { DpStatsTable } = require('../../lib/intelligence/DpHypothesisClassifier');
const Api = require('../../lib/intelligence/InferenceApi');

// names: 0 temperature, 1 humidity, 2 battery, 3 voltage, 4 current, 5 power, 6 energy, 7 state
const CATALOG = {
  names: ['temperature', 'humidity', 'battery', 'voltage', 'current', 'power', 'energy', 'state'],
  convs: ['div:10', 'div:1', 'div:1000', 'div:100', 'bool'],
  profiles: [
    [1, 0, 2, 1, 4, 2], // T/H sensor: DP1 temp /10, DP2 humidity, DP4 battery
    [1, 0, 2, 1, 4, 2], // second sibling, same layout
    [1, 7, 18, 4, 19, 5, 20, 3, 17, 6], // plug: DP1 state, DP18 current, DP19 power, DP20 voltage, DP17 energy
  ],
  cv: [[0, 1, 1], [0, 1, 1], [4, 2, 0, 0, 3]],
};

function makeDevice({ caps = [], values = {}, store = {}, app = {}, id = 'dev-1', mfr = '_TZE200_synth', pid = 'TS0601' } = {}) {
  const logs = [];
  return {
    caps: new Set(caps), values: Object.assign({}, values), store: Object.assign({}, store), writes: [], logs, app,
    getId: () => id, getData: () => ({ id }), getName: () => `Dev ${  id}`,
    hasCapability(c) { return this.caps.has(c); },
    getCapabilities() { return [...this.caps]; },
    getCapabilityValue(c) { return this.values[c] === undefined ? null : this.values[c]; },
    async setCapabilityValue(c, v) { this.values[c] = v; this.writes.push([c, v]); },
    async addCapability(c) { this.caps.add(c); },
    getStoreValue(k) { return this.store[k]; },
    async setStoreValue(k, v) { this.store[k] = JSON.parse(JSON.stringify(v)); },
    getSetting(k) { return { zb_manufacturer_name: mfr, zb_model_id: pid }[k]; },
    log: (m) => logs.push(String(m)),
    homey: { settings: { get: (k) => app[k], set: (k, v) => { app[k] = v; } } },
    driver: { id: 'synthetic' },
  };
}
function stats(rows) { const t = new DpStatsTable(); for (const [dp, v, dt] of rows) { t.observe(dp, v, dt); } return t.entries(); }
function feed(e, dp, values, dt) { let r = null; for (const v of values) { r = e.observeDp(dp, v, dt); } return r; }

describe('P3581 IoT AI v2', () => {
  describe('catalogue sibling matcher', () => {
    const m = new CatalogSimilarityMatcher({ catalog: CATALOG });
    it('indexes catalogue profiles with capability + scale from names / converters', () => {
      const idx = buildIndex(CATALOG);
      assert.equal(idx.length, 3);
      assert.deepEqual(idx[2].dps.get(20), { cap: 'measure_voltage', div: 10, bool: false });
      assert.equal(idx[2].dps.get(1).bool, true);
    });
    it('weighted Jaccard + type/range: a 2-DP signature finds the T/H siblings, not the plug', () => {
      const top = m.match(stats([[1, 215], [2, 55]]));
      assert.ok(top.length >= 2);
      assert.deepEqual(top.slice(0, 2).map((x) => x.pi).sort(), [0, 1]);
      const h = m.hint(stats([[1, 215], [2, 55]]), 1);
      assert.equal(h.capability, 'measure_temperature'); assert.equal(h.divisor, 10); assert.ok(h.p >= 0.5);
    });
    it('type disagreement and single shared DP give no vote', () => {
      assert.equal(m.hint(stats([[1, 215]]), 1), null, 'one DP id is not enough');
      const plugLike = stats([[1, true, 1], [20, 2301]]);
      const h = m.hint(plugLike, 20);
      assert.equal(h && h.capability, 'measure_voltage');
      assert.equal(m.hint(stats([[1, true, 1], [2, 55]]), 2), null, 'bool DP1 contradicts the T/H profiles');
    });
    it('the shipped catalogue loads lazily and stays cheap', () => {
      const real = new CatalogSimilarityMatcher();
      assert.ok(real.idx.length > 100);
      const t0 = Date.now(); real.match(stats([[1, 215], [2, 55], [4, 90]])); assert.ok(Date.now() - t0 < 500);
    });
    it('P3586: an engine builds no matcher at construction and the catalogue never sits in require.cache', () => {
      // P2915 load-heap gate went red (kept 10.5 MB) when every engine constructor built the shared matcher.
      const e = new IotInferenceEngine(makeDevice({ caps: ['measure_temperature'] }));
      assert.equal(e._matcher, undefined, 'no eager matcher');
      assert.ok(e.matcher && e.matcher.idx.length > 100, 'built lazily on first use');
      assert.equal(Object.keys(require.cache).some((k) => k.endsWith('unknown-dp-catalog.json')), false);
      const off = new IotInferenceEngine(makeDevice({ caps: ['measure_temperature'] }), { matcher: null });
      assert.equal(off.matcher, null, 'injected null still disables sibling matching');
    });
  });

  describe('Bayesian evidence fusion', () => {
    const ranked = [
      { capability: 'measure_temperature', divisor: 10, posterior: 0.45, applicable: true, evidence: [] },
      { capability: 'measure_humidity', divisor: 10, posterior: 0.45, applicable: true, evidence: [] },
      { capability: 'measure_power', divisor: 1, posterior: 0.1, applicable: false, evidence: [] },
    ];
    it('a sibling vote breaks a tie and is explained', () => {
      const f = fuse(ranked, { catalogHint: { capability: 'measure_temperature', divisor: 10, p: 0.8, siblings: 2 } });
      assert.equal(f[0].capability, 'measure_temperature');
      assert.ok(f[0].posterior > 0.7);
      assert.ok(f[0].evidenceSources.includes('catalog-siblings'));
      assert.ok(f[0].reasons.some((r) => r.includes('siblings agree')));
      assert.ok(Math.abs(f.reduce((a, x) => a + x.posterior, 0) - 1) < 0.01, 'calibrated (sums to 1)');
    });
    it('model-level user feedback dominates; a reject sinks the hypothesis', () => {
      assert.equal(fuse(ranked, { modelPrior: [{ capability: 'measure_humidity', divisor: 10, verdict: 'confirm' }] })[0].capability, 'measure_humidity');
      assert.equal(fuse(ranked, { modelPrior: [{ capability: 'measure_temperature', verdict: 'reject' }] })[0].capability, 'measure_humidity');
    });
    it('physics: P ~ V x I raises, a violation lowers', () => {
      const s = { last: 690, prev: null };
      assert.ok(physicsLr({ capability: 'measure_power', divisor: 10 }, s, { measure_voltage: 230, measure_current: 0.3 }).lr > 1);
      assert.ok(physicsLr({ capability: 'measure_power', divisor: 1 }, s, { measure_voltage: 230, measure_current: 0.3 }).lr < 1);
    });
  });

  describe('engine: sibling bootstrap, contradiction, model priors', () => {
    it('siblings bootstrap a mapping from 2 frames (labelled inferred, sources listed)', () => {
      const e = new IotInferenceEngine(makeDevice({ caps: ['measure_temperature', 'measure_humidity', 'measure_battery'] }), { matcher: new CatalogSimilarityMatcher({ catalog: CATALOG }) });
      e.observeDp(2, 55); e.observeDp(4, 90);
      const r = feed(e, 1, [215, 216]);
      assert.equal(r.source, 'inferred');
      assert.equal(e.profile.dps[1].capability, 'measure_temperature');
      assert.ok(e.profile.dps[1].sources.includes('catalog-siblings'));
    });
    it('without siblings the same 2 frames stay a hypothesis (v1 behaviour kept)', () => {
      const e = new IotInferenceEngine(makeDevice({ caps: ['measure_temperature', 'measure_humidity'] }), { matcher: null });
      assert.equal(feed(e, 1, [215, 216]).applied, false);
    });
    it('confirmed feedback becomes a model prior that other devices of the same model use', () => {
      const app = {};
      const a = new IotInferenceEngine(makeDevice({ caps: ['measure_temperature', 'measure_humidity'], app, id: 'a' }), { matcher: null });
      feed(a, 18, [235, 236, 237]);
      assert.equal(a.feedback({ dp: 18, verdict: 'confirm', capability: 'measure_temperature', divisor: 10 }).ok, true);
      assert.equal(app[MODEL_PRIORS_KEY]['_TZE200_synth|TS0601']['18'][0].verdict, 'confirm');
      const b = new IotInferenceEngine(makeDevice({ caps: ['measure_temperature', 'measure_humidity'], app, id: 'b' }), { matcher: null });
      const r = feed(b, 18, [241, 242]);
      assert.equal(r.capability, 'measure_temperature');
      assert.ok(b.profile.dps[18].sources.includes('user-model-prior'));
      const other = new IotInferenceEngine(makeDevice({ caps: ['measure_temperature', 'measure_humidity'], app, id: 'c', mfr: '_TZE200_other' }), { matcher: null });
      assert.equal(feed(other, 18, [241, 242]).applied, false, 'other models are not affected');
    });
  });

  describe('passive window + incoherence quarantine (t1166u)', () => {
    it('after a real attach the engine only observes during the passive window', () => {
      let now = 1e6;
      const e = new IotInferenceEngine(makeDevice({ caps: ['measure_battery'] }), { now: () => now, matcher: null, wrapHandleFrame: () => true, node: {} });
      e.install({});
      assert.equal(feed(e, 4, [80, 80, 80]).source, 'passive');
      now += PASSIVE_MS + 1;
      assert.equal(feed(e, 4, [80]).applied, true);
    });
    it('sentinels / NaN quarantine the channel, coherent frames auto-unmask it', () => {
      const g = new IncoherenceGuard();
      g.check('dp:5', 0xFFFF); g.check('dp:5', NaN);
      assert.equal(g.masked('dp:5'), true);
      g.check('dp:5', 10); g.check('dp:5', 11); assert.equal(g.masked('dp:5'), true);
      g.check('dp:5', 12); assert.equal(g.masked('dp:5'), false);
    });
    it('a learned channel going out of physics is masked without being revoked, then recovers', () => {
      const dev = makeDevice({ caps: ['measure_humidity'], store: { iot_inference_profile_v1: { v: 1, clusters: [], dps: { 2: { capability: 'measure_humidity', divisor: 1, src: 'user_confirmed', dt: 2 } }, rejected: [] } } });
      const e = new IotInferenceEngine(dev, { matcher: null });
      feed(e, 2, [140, 150]);
      assert.equal(e.observeDp(2, 160).source, 'quarantined');
      assert.ok(e.profile.dps[2], 'mapping kept');
      feed(e, 2, [50, 51, 52]);
      assert.equal(e.observeDp(2, 53).applied, true);
      assert.equal(dev.values.measure_humidity, 53);
    });
    it('ZCL vs EF00 disagreement quarantines the EF00 source only', () => {
      const g = new IncoherenceGuard();
      let q = null;
      for (let i = 0; i < 3; i++) { g.crossCheck('measure_temperature', 'zcl', 21); q = g.crossCheck('measure_temperature', 'ef00:18', 2.1) || q; }
      assert.equal(q, 'cap:measure_temperature@ef00:18');
      assert.equal(g.masked('cap:measure_temperature@ef00:18'), true);
    });
    it('user mask / unmask is sticky and persisted', () => {
      const dev = makeDevice({ caps: ['measure_battery'] });
      const e = new IotInferenceEngine(dev, { matcher: null });
      assert.equal(e.setQuarantine('dp:4', 'mask').ok, true);
      assert.equal(feed(e, 4, [80, 80, 80]).source, 'quarantined');
      assert.equal(e.setQuarantine('bad channel', 'mask').ok, false);
      const e2 = new IotInferenceEngine(dev, { matcher: null });
      assert.equal(e2.guard.masked('dp:4'), true);
      e2.setQuarantine('dp:4', 'unmask');
      assert.equal(feed(e2, 4, [80, 80, 80]).applied, true);
    });
  });

  describe('settings, provisioning and Community Profile export', () => {
    it('live setCapabilityOptions from a model-level override (merged)', async () => {
      const app = { iot_inference_overrides_v1: { v: 1, models: { '_TZE200_synth|TS0601': [{ dp: 1, capability: 'measure_temperature', divisor: 10, min: -10, max: 50, step: 0.5, decimals: 1, units: 'C' }] }, devices: {} } };
      const dev = makeDevice({ caps: ['measure_temperature'], app });
      dev.opts = { title: 'T' }; dev.getCapabilityOptions = () => Object.assign({}, dev.opts); dev.setCapabilityOptions = async (c, o) => { dev.opts = o; };
      await new IotInferenceEngine(dev, { matcher: null }).syncOptions();
      assert.deepEqual(dev.opts, { title: 'T', min: -10, max: 50, step: 0.5, decimals: 1, units: 'C' });
    });
    it('quarantine API, read-only provisioning only, anonymized community profile', async () => {
      const app = {};
      const dev = makeDevice({ caps: ['alarm_motion'], app, id: '5f1c2d3e-aaaa-bbbb-cccc-0123456789ab' });
      const e = new IotInferenceEngine(dev, { matcher: null }); dev._iotInference = e;
      feed(e, 4, [90, 90, 90]);
      const homey = { settings: dev.homey.settings, drivers: { getDrivers: () => ({ d: { getDevices: () => [dev] } }) } };
      assert.equal(Api.quarantine(homey, { deviceId: dev.getId(), channel: 'dp:9', action: 'mask' }).ok, true);
      const r = await Api.feedback(homey, { deviceId: dev.getId(), dp: 4, verdict: 'confirm', capability: 'measure_battery', provision: true });
      assert.equal(r.provision, 'added');
      assert.equal(await Api.provision(dev, 'onoff'), 'refused: only measure_/meter_/alarm_ capabilities');
      const json = JSON.stringify(Api.exportBundle(homey, '9.0.0'));
      assert.ok(json.includes('iot-community-profile'));
      assert.ok(json.includes('measure_battery'));
      assert.ok(!json.includes(dev.getId()));
      assert.ok(!/[0-9a-f]{2}(:[0-9a-f]{2}){7}|@[a-z]+\.[a-z]/i.test(json));
    });
    it('quarantine route declared, app.json under budget, Latin-1 new files', () => {
      const compose = JSON.parse(fs.readFileSync(path.join(ROOT, '.homeycompose', 'app.json'), 'utf8'));
      assert.ok(compose.api.postIotInferenceQuarantine);
      assert.ok(fs.statSync(path.join(ROOT, 'app.json')).size <= 3229468);
      for (const f of ['CatalogSimilarityMatcher.js', 'BayesianEvidenceFuser.js', 'IncoherenceGuard.js']) {
        for (const ch of fs.readFileSync(path.join(ROOT, 'lib', 'intelligence', f), 'utf8')) { assert.ok(ch.codePointAt(0) <= 0xFF, f); }
      }
    });
  });
});
