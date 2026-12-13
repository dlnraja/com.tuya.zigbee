'use strict';

/**
 * P3578 DpHypothesisClassifier - deterministic multi-signal scoring of unknown Tuya EF00 DPs.
 * Pure functions + a bounded stats table. Zero TX, zero I/O, never throws on bad input.
 *
 * weight(h) = prior(dp, cap) x band(range/typ) x context(device caps) x shape(mono/stable)
 *   prior   : 1 + 2 * DP_PRIORS[dp][cap]                 (statistical, not identity)
 *   band    : out of range -> eliminated (one contradiction kills a candidate for good);
 *             all samples inside typ -> x3, plausible but atypical -> x0.3, BOOL -> x1
 *   context : device has cap AND cap unpopulated -> x8; has cap but populated by a confirmed
 *             source -> x1 (the DP is probably NOT that cap); device lacks cap -> x0.1 (recommendation only)
 *   shape   : mono hypothesis -> x3 when >= 5 samples never decrease, x0.05 when one decreases, x1 otherwise;
 *             stable hypothesis -> x3 when coefficient of variation < 5 %
 * posterior = weight / sum(weights); confidence = posterior x min(1, n / MIN_SAMPLES).
 * apply when: cap applicable, n >= MIN_SAMPLES, summed confidence of the capability >= threshold
 * (0.80 read-only, 0.90 controllable) and the chosen scale holds >= 75 % of that capability's mass.
 */

const { DT, DT_NAME, HYPOTHESES, DP_PRIORS, READ_ONLY_CAP } = require('./constants');

const MIN_SAMPLES = 3;
const AUTO_APPLY_THRESHOLD = 0.8;
const CONTROLLABLE_THRESHOLD = 0.9;
const MAX_DPS = 24;
const DIVISOR_SHARE = 0.75;

function inferDatatype(value, datatype) {
  if (Number.isInteger(datatype) && datatype >= 0 && datatype <= 5) { return datatype; }
  if (typeof datatype === 'string') { const i = DT_NAME.indexOf(datatype.toLowerCase()); if (i >= 0) { return i; } }
  if (typeof value === 'boolean') { return DT.BOOL; }
  if (typeof value === 'number' && Number.isFinite(value)) { return DT.VALUE; }
  if (typeof value === 'string') { return DT.STRING; }
  return DT.RAW;
}

function numeric(value, dt) {
  if (dt === DT.BOOL) { return value === true || value === 1 ? 1 : value === false || value === 0 ? 0 : null; }
  if (typeof value === 'number' && Number.isFinite(value)) { return value; }
  return null;
}

function rawLen(value) {
  try {
    if (value && typeof value.length === 'number' && typeof value !== 'string') { return value.length; }
    if (value && value.type === 'Buffer' && Array.isArray(value.data)) { return value.data.length; }
  } catch (_e) { /* ignore */ }
  return typeof value === 'string' ? value.length : 0;
}

/** Bounded per-device stats table (LRU by last update). */
class DpStatsTable {
  constructor(max = MAX_DPS) { this.max = max; this.map = new Map(); }
  observe(dp, value, datatype, now = Date.now()) {
    const id = Number(dp);
    if (!Number.isInteger(id) || id < 0 || id > 255) { return null; }
    const dt = inferDatatype(value, datatype);
    let s = this.map.get(id);
    if (!s || s.dt !== dt) {
      s = { dp: id, dt, n: 0, min: null, max: null, last: null, prev: null, decreases: 0, sum: 0, sumSq: 0, firstTs: now, lastTs: now, gapAvg: 0, rawLen: 0, distinct: new Set() };
    }
    this.map.delete(id);
    this.map.set(id, s);
    while (this.map.size > this.max) { this.map.delete(this.map.keys().next().value); }
    const v = numeric(value, dt);
    s.n++;
    if (s.n > 1) { s.gapAvg = s.gapAvg + ((now - s.lastTs) - s.gapAvg) / (s.n - 1); }
    s.lastTs = now;
    s.rawLen = rawLen(value);
    if (v !== null) {
      if (s.last !== null && v < s.last) { s.decreases++; }
      s.prev = s.last; s.last = v;
      s.min = s.min === null ? v : Math.min(s.min, v);
      s.max = s.max === null ? v : Math.max(s.max, v);
      s.sum += v; s.sumSq += v * v;
      if (s.distinct.size < 16) { s.distinct.add(v); }
    }
    return s;
  }
  get(dp) { return this.map.get(Number(dp)) || null; }
  entries() { return [...this.map.values()]; }
}

function cv(s) {
  if (!s.n || s.last === null) { return 1; }
  const mean = s.sum / s.n;
  if (!mean) { return 1; }
  const variance = Math.max(0, s.sumSq / s.n - mean * mean);
  return Math.sqrt(variance) / Math.abs(mean);
}

/**
 * Score every compatible hypothesis.
 * ctx: { caps: Set, fed: Set (caps populated by a confirmed source), rejected: Set('dp:cap:div') }
 * @returns {Array<{capability, divisor, confidence, posterior, applicable, evidence: string[]}>}
 */
function score(s, ctx = {}) {
  if (!s || !s.n) { return []; }
  const caps = ctx.caps instanceof Set ? ctx.caps : new Set(ctx.caps || []);
  const fed = ctx.fed instanceof Set ? ctx.fed : new Set(ctx.fed || []);
  const rejected = ctx.rejected instanceof Set ? ctx.rejected : new Set(ctx.rejected || []);
  const priors = DP_PRIORS[s.dp] || {};
  const out = [];
  for (const h of HYPOTHESES) {
    if (!h.dt.includes(s.dt)) { continue; }
    const key = `${s.dp  }:${  h.cap  }:${  h.div || 1}`;
    if (rejected.has(key) || rejected.has(`${s.dp  }:${  h.cap}`)) { continue; }
    const ev = [];
    let w = 1 + 2 * (priors[h.cap] || 0);
    if (priors[h.cap]) { ev.push(`prior ${  priors[h.cap]}`); }
    if (s.dt === DT.VALUE) {
      if (s.min === null) { continue; }
      if (s.min < h.range[0] || s.max > h.range[1]) { continue; } // contradiction -> eliminated
      if (s.min >= h.typ[0] && s.max <= h.typ[1]) { w *= 3; ev.push('typical band'); } else { w *= 0.3; ev.push('atypical'); }
      if (h.mono) {
        if (s.decreases > 0) { w *= 0.05; ev.push('not monotonic'); } else if (s.n >= 5 && s.max > s.min) { w *= 3; ev.push('monotonic'); }
      }
      if (h.stable && s.n >= 2 && cv(s) < 0.05) { w *= 3; ev.push('stable'); }
    }
    const has = caps.has(h.cap);
    const isFed = fed.has(h.cap);
    if (has && !isFed) { w *= 8; ev.push('driver cap unpopulated'); } else if (has) { ev.push('driver cap already fed'); } else { w *= 0.1; ev.push('cap not on device'); }
    out.push({ capability: h.cap, divisor: h.div || 1, weight: w, applicable: has && !isFed, evidence: ev });
  }
  const total = out.reduce((a, c) => a + c.weight, 0) || 1;
  const conv = Math.min(1, s.n / MIN_SAMPLES);
  for (const c of out) {
    c.posterior = Math.round((c.weight / total) * 1000) / 1000;
    c.confidence = Math.round((c.weight / total) * conv * 1000) / 1000;
    delete c.weight;
  }
  return out.sort((a, b) => b.confidence - a.confidence);
}

function thresholdFor(cap, base = AUTO_APPLY_THRESHOLD) {
  return READ_ONLY_CAP.test(cap) ? base : Math.max(base, CONTROLLABLE_THRESHOLD);
}

/** Decide whether the top hypothesis may be auto-applied. */
function decide(s, ctx = {}, threshold = AUTO_APPLY_THRESHOLD) {
  const ranked = score(s, ctx);
  const top = ranked[0] || null;
  if (!top) { return { top: null, ranked: [], apply: false }; }
  // WHY: two scales of the same capability (e.g. humidity /1 vs /10) split the mass; decide the
  // capability on its summed confidence, then require the chosen scale to dominate its siblings.
  const capConf = ranked.filter((h) => h.capability === top.capability).reduce((a, h) => a + h.confidence, 0);
  top.capabilityConfidence = Math.round(capConf * 1000) / 1000;
  const divShare = capConf > 0 ? top.confidence / capConf : 0;
  const apply = !!(top.applicable && s.n >= MIN_SAMPLES && top.capabilityConfidence >= thresholdFor(top.capability, threshold) && divShare >= DIVISOR_SHARE);
  return { top, ranked: ranked.slice(0, 3), apply };
}

function convert(value, dt, divisor) {
  if (dt === DT.BOOL) { return value === true || value === 1; }
  const n = Number(value);
  if (!Number.isFinite(n)) { return undefined; }
  return Math.round((n / (divisor || 1)) * 1000) / 1000;
}

/** True when a new raw value contradicts an applied mapping (out of its plausible range). */
function contradicts(mapping, value, dt) {
  const h = HYPOTHESES.find((x) => x.cap === mapping.capability && (x.div || 1) === (mapping.divisor || 1));
  if (!h) { return false; }
  if (!h.dt.includes(dt)) { return true; }
  if (dt !== DT.VALUE) { return false; }
  const n = Number(value);
  return !Number.isFinite(n) || n < h.range[0] || n > h.range[1];
}

module.exports = { DIVISOR_SHARE, MIN_SAMPLES, AUTO_APPLY_THRESHOLD, CONTROLLABLE_THRESHOLD, MAX_DPS, inferDatatype, DpStatsTable, score, decide, convert, contradicts, thresholdFor };
