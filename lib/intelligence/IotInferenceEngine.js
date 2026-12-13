'use strict';

/**
 * P3578 IotInferenceEngine - per-device orchestrator of the local "IoT intelligence" (t1161u, t1162u).
 *
 *  1. ClusterAutoInjector   : missing ZCL clusters injected at runtime (no more cluster_unavailable
 *                             NAK), injected clusters wired to capabilities the driver ALREADY has.
 *  2. DpHypothesisClassifier: unknown Tuya DPs scored (priors x datatype x range x driver context x
 *                             convergence); auto-applied only >= threshold on an unpopulated cap.
 *  3. Persistent profile    : store 'iot_inference_profile_v1' (bounded) + privacy-safe snapshot.
 *  4. WakeupProbeScheduler  : IAS enroll / attribute reads / Tuya dataQuery only when awake, rate-limited.
 *  + UserOverrides          : user rules always win over inference; feedback confirm/reject/correct.
 *
 * Layering: requires only lib/intelligence/* (and receives device-level helpers through opts), so it
 * adds no require() cycle (test/critical/p3576-architecture-boundaries). Every public method is
 * wrapped: a failure here can never break a driver. Zero IEEE / keys in logs or snapshot.
 * Kill switch: device setting/store 'iot_inference_off' = true, app setting 'iot_inference_disabled'
 * = true, or env HOMEY_IOT_INFERENCE=0.
 */

const C = require('./constants');
const K = require('./DpHypothesisClassifier');
const U = require('./UserOverrides');
const { ClusterAutoInjector, hexId } = require('./ClusterAutoInjector');
const { WakeupProbeScheduler } = require('./WakeupProbeScheduler');
const { syncCapabilityOptions } = require('./CapabilityOptionsSync');
const { fuse } = require('./BayesianEvidenceFuser');
const { IncoherenceGuard } = require('./IncoherenceGuard');
const { CatalogSimilarityMatcher } = require('./CatalogSimilarityMatcher');

const MODEL_PRIORS_KEY = 'iot_inference_model_priors_v1';
let _sharedMatcher = null;
function sharedMatcher() {
  if (_sharedMatcher === null) { try { _sharedMatcher = new CatalogSimilarityMatcher(); } catch (_e) { _sharedMatcher = false; } }
  return _sharedMatcher || null;
}

const STORE_KEY = 'iot_inference_profile_v1';
const MAX_LEARNED_DPS = 16;
const MAX_REJECTED = 32;
const MAX_LOGS = 40;
const RULES_TTL_MS = 15000;
const MAX_TOP_KEYS = 32;

function safe(fn, dflt) { try { return fn(); } catch (_e) { return dflt; } }

function killed(device) {
  return safe(() => {
    if (typeof process !== 'undefined' && process.env && process.env.HOMEY_IOT_INFERENCE === '0') { return true; }
    if (safe(() => device.getSetting('iot_inference_off')) === true) { return true; }
    if (safe(() => device.getStoreValue('iot_inference_off')) === true) { return true; }
    return safe(() => device.homey.settings.get('iot_inference_disabled')) === true;
  }, false);
}

function emptyProfile() { return { v: 1, clusters: [], dps: {}, rejected: [], quarantine: {} }; }

function loadProfile(device) {
  const p = safe(() => device.getStoreValue(STORE_KEY), null);
  if (!p || typeof p !== 'object' || p.v !== 1) { return emptyProfile(); }
  const out = emptyProfile();
  out.clusters = Array.isArray(p.clusters) ? p.clusters.slice(0, 16).filter((c) => c && Number.isInteger(c.ep) && Number.isInteger(c.cluster)) : [];
  for (const [dp, m] of Object.entries(p.dps || {}).slice(0, MAX_LEARNED_DPS)) {
    if (m && typeof m.capability === 'string') { out.dps[dp] = { capability: m.capability, divisor: Number(m.divisor) || 1, conf: Number(m.conf) || 0, n: Number(m.n) || 0, src: m.src === 'user_confirmed' ? 'user_confirmed' : 'inferred', dt: Number.isInteger(m.dt) ? m.dt : C.DT.VALUE, sources: Array.isArray(m.sources) ? m.sources.slice(0, 4) : undefined }; }
  }
  out.rejected = Array.isArray(p.rejected) ? p.rejected.filter((x) => typeof x === 'string').slice(-MAX_REJECTED) : [];
  if (p.quarantine && typeof p.quarantine === 'object') { out.quarantine = {}; for (const [k, a] of Object.entries(p.quarantine).slice(0, 32)) { if (a === 'mask' || a === 'unmask') { out.quarantine[k] = a; } } }
  return out;
}

/** Zone status bits from a number or a zigbee-clusters bitmap object. */
function zoneBits(v) {
  if (typeof v === 'number') { return { alarm: (v & 0x03) !== 0, tamper: (v & 0x04) !== 0, battery: (v & 0x08) !== 0 }; }
  if (v && typeof v === 'object') {
    let names = null;
    if (typeof v.getBits === 'function') { names = safe(() => v.getBits(), null); }
    const has = (n) => names ? names.includes(n) : !!v[n];
    return { alarm: has('alarm1') || has('alarm2'), tamper: has('tamper'), battery: has('battery') };
  }
  return null;
}

/** Tuya EF00 frame -> [{dp, type, value}] (bounded). */
function parseTuyaFrame(frame) {
  const out = [];
  if (!frame || frame.length < 5) { return out; }
  const fc = frame[0];
  if ((fc & 0x03) !== 0x01) { return out; }
  const off = fc & 0x04 ? 5 : 3;
  const cmd = frame[off - 1];
  if (![0x01, 0x02, 0x05, 0x06].includes(cmd)) { return out; }
  let p = off + 2;
  while (p + 4 <= frame.length && out.length < 16) {
    const dp = frame[p]; const type = frame[p + 1]; const len = frame.readUInt16BE(p + 2);
    p += 4;
    if (p + len > frame.length) { break; }
    const b = frame.subarray(p, p + len);
    let value = Buffer.from(b);
    if (type === C.DT.BOOL && len >= 1) { value = b[len - 1] !== 0; }
    else if (type === C.DT.VALUE && len === 4) { value = b.readInt32BE(0); }
    else if ((type === C.DT.ENUM || type === C.DT.VALUE) && len >= 1 && len <= 4) { value = b.readUIntBE(0, len); }
    out.push({ dp, type, value });
    p += len;
  }
  return out;
}

class IotInferenceEngine {
  /**
   * @param {object} device Homey device
   * @param {object} opts { zclNode, node, getClusterClass, getCoordinatorIeee, now, threshold, wrapHandleFrame }
   */
  /** Catalogue sibling matcher: injected (tests/tools, null = off) or the lazily built shared one. */
  get matcher() { return this._matcher !== undefined ? this._matcher : sharedMatcher(); }

  set matcher(m) { this._matcher = m; }

  constructor(device, opts = {}) {
    this.device = device;
    this.opts = opts;
    this.now = opts.now || (() => Date.now());
    this.threshold = Number.isFinite(opts.threshold) ? opts.threshold : K.AUTO_APPLY_THRESHOLD;
    this.zclNode = opts.zclNode || safe(() => device.zclNode, null);
    this.stats = new K.DpStatsTable();
    this.profile = loadProfile(device);
    this.owned = new Set(Object.values(this.profile.dps).map((m) => m.capability));
    this.logs = 0;
    this.lastTop = new Map();
    this.zoneType = null;
    this.ef00Seen = false;
    this.tuyaRaw = false;
    this.rulesCache = null;
    this.ruleErrors = [];
    this.overrideHits = 0;
    this.prober = new WakeupProbeScheduler({ now: this.now, log: (m) => this.log(m) });
    // P3581: passive window only after a real attach (install); direct construction (tools/tests) is active.
    this.guard = new IncoherenceGuard({ now: this.now });
    this.guard.t0 = -Infinity;
    for (const [k, a] of Object.entries(this.profile.quarantine || {})) { this.guard.setUser(k, a); }
    // P3586: the shared catalogue matcher is built on FIRST USE (an unknown DP to classify), never at
    // construction: building it in every engine constructor pinned the parsed catalogue + index (~1.2 MB)
    // for the app lifetime even on homes with zero unknown DPs (P2915 load-heap gate: kept 10.5 MB >= 10.5).
    this._matcher = opts.matcher;
    this.injector = new ClusterAutoInjector({
      zclNode: this.zclNode,
      getClusterClass: opts.getClusterClass || (() => null),
      log: (m) => this.log(m),
      onInjected: (info) => this._onInjected(info),
    });
  }

  log(msg) {
    if (this.logs >= MAX_LOGS) { return; }
    this.logs++;
    safe(() => this.device.log(`[IOT-AI] P3578 ${  msg}`));
  }

  // ---- install / raw tap ----------------------------------------------------------------

  install(node) {
    const n = node || this.opts.node || safe(() => this.device.node, null) || safe(() => this.zclNode.node, null);
    const wrap = this.opts.wrapHandleFrame;
    if (!n || typeof wrap !== 'function') { return false; }
    const ep1 = safe(() => this.zclNode.endpoints[1], null);
    this.tuyaRaw = !!ep1 && !C.ALT_NAMES[0xEF00].some((k) => ep1.clusters && ep1.clusters[k]);
    wrap(n, 'iot-inference-p3578', (args, next) => {
      try { this.onFrame(args[0], args[1], args[2]); } catch (_e) { /* never blocks RX */ }
      return next(...args);
    });
    this.guard.t0 = Number.isFinite(this.opts.passiveMs) ? this.now() - (60000 - this.opts.passiveMs) : this.now();
    this.syncOptions(); // user ranges re-applied at init (survive capability recycle / hot swap)
    const restored = this.injector.restore(this.profile.clusters);
    if (restored) { this.log(`restored ${  restored  } learned cluster(s) from store`); }
    return true;
  }

  onFrame(endpointId, clusterId, frame) {
    if (killed(this.device)) { return; }
    const ep = Number(endpointId) || 1;
    const buf = Buffer.isBuffer(frame) ? frame : frame ? safe(() => Buffer.from(frame), null) : null;
    if (!buf) { return; }
    this.injector.inspect(ep, Number(clusterId), buf);
    if (Number(clusterId) === 0xEF00) {
      if (!this.ef00Seen) { this.ef00Seen = true; this._queueTuyaQueryIfSilent(); }
      if (this.tuyaRaw) {
        // WHY: no Tuya cluster in the interview -> no manager parses these DPs; feed the classifier.
        for (const r of parseTuyaFrame(buf)) { this.observeDp(r.dp, r.value, r.type); }
      }
    }
    this.prober.onWake(ep);
  }

  // ---- capability helpers -----------------------------------------------------------------

  has(cap) { return safe(() => typeof this.device.hasCapability === 'function' && this.device.hasCapability(cap), false); }

  caps() { return new Set(safe(() => this.device.getCapabilities(), []) || []); }

  fedCaps() {
    const fed = new Set();
    for (const cap of this.caps()) {
      if (this.owned.has(cap)) { continue; }
      const v = safe(() => this.device.getCapabilityValue(cap), null);
      if (v !== null && v !== undefined) { fed.add(cap); }
    }
    for (const m of Object.values(this.profile.dps)) { fed.add(m.capability); } // one DP per capability
    return fed;
  }

  setCap(cap, value, src) {
    if (value === undefined || value === null || !this.has(cap)) { return false; }
    const d = this.device;
    const p = safe(() => typeof d.safeSetCapabilityValue === 'function' ? d.safeSetCapabilityValue(cap, value, { source: src }) : d.setCapabilityValue(cap, value), null);
    if (p && typeof p.catch === 'function') { p.catch(() => {}); }
    return true;
  }

  persist() {
    const p = this.profile;
    p.clusters = this.injector.list().map((c) => ({ ep: c.ep, cluster: c.cluster })).slice(0, 16);
    const r = safe(() => this.device.setStoreValue(STORE_KEY, p), null);
    if (r && typeof r.catch === 'function') { r.catch(() => {}); }
  }

  // ---- pillar 1: injected cluster wiring ------------------------------------------------------

  _onInjected(info) {
    this.persist();
    const inst = info.instance;
    const name = info.name;
    // WHY: P3573 Zg204zRawFallback already decodes these clusters raw for the ZG-204Z; we only keep
    // the injected object (no NAK) and let P3573 own the capability writes and the enrollment.
    const zg = !!this.device._p3573Zg204z && ['iasZone', 'occupancySensing', 'powerConfiguration', 'illuminanceMeasurement'].includes(name);
    if (zg || !inst || typeof inst.on !== 'function') { return; }
    const routes = C.ZCL_ROUTES[name];
    if (routes) {
      for (const [attr, [cap, conv]] of Object.entries(routes)) {
        inst.on(`attr.${  attr}`, (v) => { const x = safe(() => conv(v)); if (x !== undefined) { if (typeof x === 'number') { this.guard.crossCheck(cap, 'zcl', x); } this.setCap(cap, x, 'p3578-injected'); } });
      }
      if (name === 'occupancySensing') { this._queueRead('read_occupancy', inst, ['occupancy']); }
      if (name === 'powerConfiguration' && this.has('measure_battery') && safe(() => this.device.getCapabilityValue('measure_battery'), null) === null) { this._queueRead('read_battery', inst, ['batteryPercentageRemaining']); }
    }
    if (name === 'iasZone') {
      inst.onZoneStatusChangeNotification = (args) => { this.feedIas(args && args.zoneStatus); };
      inst.onZoneEnrollRequest = (args) => { if (args && args.zoneType !== undefined) { this.zoneType = args.zoneType; } this.queueEnroll(inst, true); };
      inst.on('attr.zoneStatus', (v) => this.feedIas(v));
      inst.on('attr.zoneType', (v) => { this.zoneType = v; });
      this.queueEnroll(inst, false);
      this._queueRead('read_zoneStatus', inst, ['zoneStatus', 'zoneType']);
    }
  }

  iasCap() {
    const t = this.zoneType;
    const byType = t !== null && t !== undefined ? C.IAS_ZONE_CAP[t] : null;
    if (byType && this.has(byType)) { return byType; }
    return C.IAS_FALLBACK.find((c) => this.has(c)) || null;
  }

  feedIas(zs) {
    const b = zoneBits(zs);
    if (!b) { return false; }
    const cap = this.iasCap();
    if (cap) { this.setCap(cap, b.alarm, 'p3578-ias'); }
    this.setCap('alarm_tamper', b.tamper, 'p3578-ias');
    this.setCap('alarm_battery', b.battery, 'p3578-ias');
    return true;
  }

  queueEnroll(inst, urgent) {
    this.prober.add('ias_enroll', async () => {
      let cie = null;
      if (typeof this.opts.getCoordinatorIeee === 'function') { cie = await Promise.resolve(this.opts.getCoordinatorIeee()).catch(() => null); }
      if (cie && typeof inst.writeAttributes === 'function') {
        await inst.writeAttributes({ iasCIEAddress: cie }).catch(() => null);
      }
      if (typeof inst.zoneEnrollResponse === 'function') {
        await inst.zoneEnrollResponse({ enrollResponseCode: 'success', zoneId: 0 });
        this.log(`IAS zone enrolled (injected iasZone${  cie ? ', CIE written' : ', CIE unknown'  })`);
        return true;
      }
      return false;
    }, urgent ? 0 : 1);
  }

  _queueRead(key, inst, attrs) {
    this.prober.add(key, async () => {
      if (typeof inst.readAttributes !== 'function') { return false; }
      const r = await inst.readAttributes(attrs);
      if (r && r.zoneStatus !== undefined) { this.feedIas(r.zoneStatus); }
      if (r && r.zoneType !== undefined) { this.zoneType = r.zoneType; }
      if (r && r.occupancy !== undefined) { const x = C.ZCL_ROUTES.occupancySensing.occupancy[1](r.occupancy); if (x !== undefined) { this.setCap('alarm_motion', x, 'p3578-read'); } }
      if (r && r.batteryPercentageRemaining !== undefined) { const x = C.ZCL_ROUTES.powerConfiguration.batteryPercentageRemaining[1](r.batteryPercentageRemaining); if (x !== undefined) { this.setCap('measure_battery', x, 'p3578-read'); } }
      return !!r;
    }, 3);
  }

  _queueTuyaQueryIfSilent() {
    // WHY (skill SLEEPY_TUYA): never a DP query storm on IAS-only sensors; only when EF00 frames are
    // really seen AND a declared measurement/alarm is still empty.
    if (this.injector.injected.has(`1:${  0x0500}`) || this.device._p3573Zg204z) { return; }
    const silent = [...this.caps()].some((c) => C.READ_ONLY_CAP.test(c) && safe(() => this.device.getCapabilityValue(c), null) === null);
    if (!silent) { return; }
    const ep1 = safe(() => this.zclNode.endpoints[1], null);
    const tuya = ep1 && ep1.clusters && C.ALT_NAMES[0xEF00].map((k) => ep1.clusters[k]).find(Boolean);
    if (!tuya || typeof tuya.dataQuery !== 'function') { return; }
    this.prober.add('tuya_dataQuery', async () => { await tuya.dataQuery({}); return false; }, 6);
  }

  // ---- pillar 2: unknown DP inference ------------------------------------------------------

  rules() {
    const now = this.now();
    if (!this.rulesCache || now - this.rulesCache.ts > RULES_TTL_MS) {
      this.rulesCache = { ts: now, map: safe(() => U.resolveRules(this.device), new Map()) };
    }
    return this.rulesCache.map;
  }

  invalidateRules() { this.rulesCache = null; return this.syncOptions(); }

  /** Push user min/max/step/decimals/units to the capability UI (merged, diff-only). */
  syncOptions() {
    try {
      return syncCapabilityOptions(this.device, this.rules()).then((r) => {
        if (r.applied.length || r.restored.length) { this.log(`capability options applied=${  r.applied.join(',')  } restored=${  r.restored.join(',')}`); }
        return r;
      });
    } catch (_e) { return Promise.resolve({ applied: [], restored: [] }); }
  }

  /**
   * User override first (any DP, known or unknown). Returns true when the override handled the
   * report (written, or deliberately dropped as out of range), false to let the driver continue.
   */
  applyUserOverride(dp, value) {
    const rule = this.rules().get(Number(dp));
    if (!rule || rule.disabled || !rule.capability || !this.has(rule.capability)) { return false; }
    const r = U.applyRule(rule, value);
    this.overrideHits++;
    if (!r.ok) { this.log(`override DP${  dp  } -> ${  rule.capability  } dropped (${  r.reason  })`); return true; }
    this.setCap(rule.capability, r.value, 'p3578-user-override');
    return true;
  }

  rejectedSet() { return new Set(this.profile.rejected); }

  reject(key) {
    if (!this.profile.rejected.includes(key)) { this.profile.rejected.push(key); }
    while (this.profile.rejected.length > MAX_REJECTED) { this.profile.rejected.shift(); }
  }

  /** Model-level priors (confirmed / rejected by users of the same manufacturerName + modelId). */
  modelPriors(dp) {
    try {
      const all = this.device.homey.settings.get(MODEL_PRIORS_KEY);
      const m = all && all[U.identity(this.device).model];
      const list = m && m[String(dp)];
      return Array.isArray(list) ? list.slice(0, 8) : [];
    } catch (_e) { return []; }
  }

  capValues() {
    const o = {};
    for (const c of ['measure_voltage', 'measure_current', 'measure_power']) { const v = safe(() => this.device.getCapabilityValue(c), null); if (typeof v === 'number') { o[c] = v; } }
    return o;
  }

  /** Observe one unmapped DP. Returns { applied, capability?, value?, source, top? }. */
  observeDp(dp, value, datatype) {
    try {
      if (killed(this.device)) { return { applied: false, source: 'killed' }; }
      const id = Number(dp);
      const rule = this.rules().get(id);
      if (rule) {
        if (rule.disabled) { return { applied: false, source: 'user-disabled' }; }
        const handled = this.applyUserOverride(id, value);
        return { applied: handled, capability: rule.capability, source: 'user-override' };
      }
      const s = this.stats.observe(id, value, datatype, this.now());
      if (!s) { return { applied: false, source: 'invalid' }; }
      const ch = `dp:${  id}`;
      const numVal = typeof value === 'number' ? value : typeof value === 'boolean' ? value ? 1 : 0 : s.dt === C.DT.VALUE ? NaN : 0;
      const learned = this.profile.dps[id];
      if (learned) {
        if (learned.src !== 'user_confirmed' && K.contradicts(learned, value, s.dt)) {
          this.reject(`${id  }:${  learned.capability  }:${  learned.divisor}`);
          delete this.profile.dps[id];
          this.owned.delete(learned.capability);
          this.persist();
          this.log(`DP${  id  } -> ${  learned.capability  } revoked (contradicting value)`);
          return { applied: false, source: 'revoked' };
        }
        this.guard.check(ch, numVal, s.dt === C.DT.BOOL ? null : learned.capability, learned.divisor);
        if (this.guard.masked(ch) || this.guard.masked(`cap:${  learned.capability  }@ef00:${  id}`)) { return { applied: false, capability: learned.capability, source: 'quarantined' }; }
        const v = K.convert(value, s.dt, learned.divisor);
        if (typeof v === 'number') { this.guard.crossCheck(learned.capability, `ef00:${  id}`, v); }
        return { applied: this.setCap(learned.capability, v, 'p3578-learned'), capability: learned.capability, value: v, source: learned.src };
      }
      this.guard.check(ch, s.dt === C.DT.VALUE || s.dt === C.DT.BOOL ? numVal : 0, null);
      if (this.guard.masked(ch)) { return { applied: false, source: 'quarantined' }; }
      const ctx = { caps: this.caps(), fed: this.fedCaps(), rejected: this.rejectedSet() };
      const ranked = K.score(s, ctx);
      let hint = null;
      if (this.matcher && (s.dt === C.DT.VALUE || s.dt === C.DT.BOOL)) { hint = safe(() => this.matcher.hint(this.stats.entries(), id), null); }
      const fused = fuse(ranked, { stats: s, catalogHint: hint, values: this.capValues(), modelPrior: this.modelPriors(id) });
      const top = fused[0] || null;
      let apply = false; let conf = 0;
      if (top) {
        const capMass = fused.filter((h) => h.capability === top.capability).reduce((a, h) => a + h.posterior, 0);
        const catalogAgrees = !!(hint && hint.capability === top.capability && hint.divisor === top.divisor && hint.p >= 0.5);
        const userAgrees = top.evidenceSources.includes('user-model-prior');
        const minN = userAgrees || catalogAgrees ? 2 : K.MIN_SAMPLES;
        conf = Math.round(capMass * Math.min(1, s.n / minN) * 1000) / 1000;
        const phantom = this.tuyaRaw && !catalogAgrees && !userAgrees;
        const thr = Math.max(K.thresholdFor(top.capability, this.threshold), phantom ? K.CONTROLLABLE_THRESHOLD : 0);
        const physOk = s.dt !== C.DT.VALUE || this.guard.check(`cand:${  id}`, s.last, top.capability, top.divisor).ok;
        apply = top.applicable && s.n >= minN && conf >= thr && (capMass > 0 ? top.posterior / capMass : 0) >= K.DIVISOR_SHARE && physOk && !this.guard.passive();
        top.confidence = conf;
      }
      if (apply && Object.keys(this.profile.dps).length < MAX_LEARNED_DPS) {
        const m = { capability: top.capability, divisor: top.divisor, conf, n: s.n, src: 'inferred', dt: s.dt, sources: top.evidenceSources.slice(0, 4), reasons: top.reasons.slice(0, 4) };
        this.profile.dps[id] = m;
        this.owned.add(m.capability);
        this.persist();
        const v = K.convert(value, s.dt, m.divisor);
        this.log(`DP${  id  } learned -> ${  m.capability  } /${  m.divisor  } (confidence ${  conf  }, n=${  s.n  }, ${  m.sources.join('+')  })`);
        return { applied: this.setCap(m.capability, v, 'p3578-inferred'), capability: m.capability, value: v, source: 'inferred', top };
      }
      const sig = top ? `${top.capability  }/${  top.divisor}` : 'none';
      if (this.lastTop.get(id) !== sig) {
        if (!this.lastTop.has(id) && this.lastTop.size >= MAX_TOP_KEYS) { this.lastTop.delete(this.lastTop.keys().next().value); }
        this.lastTop.set(id, sig);
        this.log(`DP${  id  } (${  C.DT_NAME[s.dt]  }, n=${  s.n  }${this.guard.passive() ? ', passive window' : ''  }) hypotheses: ${  fused.slice(0, 3).map((h) => `${h.capability  }/${  h.divisor  }=${  h.posterior}`).join(', ') || 'none'}`);
      }
      return { applied: false, source: this.guard.passive() ? 'passive' : 'hypothesis', top };
    } catch (e) {
      return { applied: false, source: 'error' };
    }
  }

  /** User quarantine control for one channel: mask | unmask | auto. */
  setQuarantine(channel, action) {
    if (typeof channel !== 'string' || !/^(dp:\d{1,3}|cap:[a-z0-9_.]+@[a-z0-9:]+|zcl:[a-zA-Z0-9.]+)$/.test(channel)) { return { ok: false, error: 'invalid channel' }; }
    if (!this.guard.setUser(channel, action)) { return { ok: false, error: 'action must be mask/unmask/auto' }; }
    this.profile.quarantine = this.guard.userChoices();
    this.persist();
    return { ok: true };
  }

  /** Record a confirmed / rejected mapping as a model-level prior for every device of this model. */
  pushModelPrior(e) {
    try {
      const st = this.device.homey && this.device.homey.settings;
      if (!st || !e.capability || e.verdict === 'correct') { return; }
      const model = U.identity(this.device).model;
      if (!model || model === '|') { return; }
      const all = st.get(MODEL_PRIORS_KEY) || {};
      if (!all[model] && Object.keys(all).length >= 200) { return; }
      const m = all[model] || {};
      const list = (m[String(e.dp)] || []).filter((x) => !(x.capability === e.capability && (x.divisor || 1) === (e.divisor || 1)));
      list.push({ capability: e.capability, divisor: e.divisor || undefined, verdict: e.verdict, ts: e.ts });
      m[String(e.dp)] = list.slice(-8);
      if (Object.keys(m).length > 32) { return; }
      all[model] = m;
      st.set(MODEL_PRIORS_KEY, all);
    } catch (_e) { /* optional */ }
  }

  /** User feedback on one DP: confirm | reject | correct. Returns { ok, error? }. */
  feedback(body) {
    try {
      const ident = U.identity(this.device);
      const f = U.makeFeedbackEntry(ident, body || {}, this.now());
      if (!f.ok) { return f; }
      const e = f.entry;
      const cur = this.profile.dps[e.dp];
      if (e.verdict === 'confirm') {
        const s = this.stats.get(e.dp);
        const top = s ? K.score(s, { caps: this.caps(), fed: new Set(), rejected: this.rejectedSet() })[0] : null;
        const capability = e.capability || (cur && cur.capability) || (top && top.capability);
        if (!capability) { return { ok: false, error: 'nothing to confirm' }; }
        const divisor = e.divisor || (cur && cur.capability === capability ? cur.divisor : top && top.capability === capability ? top.divisor : 1);
        this.profile.dps[e.dp] = { capability, divisor, conf: 1, n: s ? s.n : 0, src: 'user_confirmed', dt: s ? s.dt : C.DT.VALUE };
        this.owned.add(capability);
      } else if (e.verdict === 'reject') {
        const capability = e.capability || (cur && cur.capability);
        if (!capability) { return { ok: false, error: 'capability required' }; }
        this.reject(`${e.dp  }:${  capability}`);
        if (cur && cur.capability === capability) { delete this.profile.dps[e.dp]; this.owned.delete(capability); }
      } else {
        const list = U.parseRules(safe(() => this.device.getStoreValue(U.DEVICE_KEY), null)).rules.filter((r) => r.dp !== e.dp);
        list.push(e.override);
        const r = safe(() => this.device.setStoreValue(U.DEVICE_KEY, JSON.stringify(list)), null);
        if (r && typeof r.catch === 'function') { r.catch(() => {}); }
        if (cur) { delete this.profile.dps[e.dp]; this.owned.delete(cur.capability); }
        this.invalidateRules();
      }
      this.persist();
      this.pushModelPrior(e);
      return { ok: true, entry: e };
    } catch (err) {
      return { ok: false, error: 'feedback failed' };
    }
  }

  // ---- pillar 3: diagnostics -------------------------------------------------------------

  getDiagnosticsSnapshot() {
    try {
      const ident = U.identity(this.device);
      const caps = this.caps(); const fed = this.fedCaps(); const rej = this.rejectedSet();
      const dps = this.stats.entries().map((s) => ({
        dp: s.dp, datatype: C.DT_NAME[s.dt], n: s.n, min: s.min, max: s.max, last: s.last, rawLen: s.dt === C.DT.RAW || s.dt === C.DT.STRING ? s.rawLen : undefined,
        monotonic: s.n > 1 ? s.decreases === 0 : null,
        top: K.score(s, { caps, fed, rejected: rej }).slice(0, 3).map((h) => ({ capability: h.capability, divisor: h.divisor, confidence: h.confidence, applicable: h.applicable })),
        applied: this.profile.dps[s.dp] ? Object.assign({}, this.profile.dps[s.dp]) : null,
      }));
      for (const [dp, m] of Object.entries(this.profile.dps)) {
        if (!dps.some((x) => String(x.dp) === dp)) { dps.push({ dp: Number(dp), datatype: C.DT_NAME[m.dt] || 'value', n: 0, applied: Object.assign({}, m), top: [] }); }
      }
      const rules = [...this.rules().values()];
      return U.anonymize({
        engine: 'P3578', enabled: !killed(this.device), model: ident.model, driver: ident.drv,
        clusters: this.injector.list().map((c) => ({ ep: c.ep, cluster: hexId(c.cluster), name: c.name, frames: c.frames, injected: true })),
        unknownClusters: [...this.injector.missingSeen.entries()].map(([k, n]) => ({ at: k, frames: n })),
        dps, rejected: [...rej], overrides: rules, overrideHits: this.overrideHits, ruleErrors: this.ruleErrors,
        probes: this.prober.snapshot(), threshold: this.threshold,
        quarantine: this.guard.snapshot(), passive: this.guard.passive(),
        siblings: this.matcher ? safe(() => this.matcher.match(this.stats.entries()).map((m) => ({ profile: m.pi, similarity: m.sim, sharedDps: m.shared })), []) : [],
      });
    } catch (_e) {
      return { engine: 'P3578', error: 'snapshot failed' };
    }
  }
}

module.exports = { IotInferenceEngine, MODEL_PRIORS_KEY, STORE_KEY, killed, loadProfile, zoneBits, parseTuyaFrame, MAX_LEARNED_DPS };
