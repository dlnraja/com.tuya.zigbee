'use strict';

/**
 * P3581 CatalogSimilarityMatcher - sibling-family matching of an unknown device's observed DP
 * signature against the shipped per-couple catalogue (lib/zigbee/data/unknown-dp-catalog.json v2:
 * 603 DP profiles / 1304 couples, Z2M tuyaDatapoints + ZHA quirks + deCONZ DDF fill-ins).
 *
 * Inspiration (re-expressed, no code copied):
 *  - make-all/tuya-local helpers/device_config.py (Jason Rumney): match_quality() = share of the
 *    device's DPs explained by a config, _typematch() rejects a config whose DP type disagrees.
 *  - w35l3y personal-tuya-devices "configure for similarity" (pick the closest known profile).
 *  - Z2M generateDefinition.ts (Koenkk): features derived from what the device actually exposes.
 * Score (weighted Jaccard + type/range compatibility):
 *   sim = sum(compatible shared DP = 1, incompatible shared DP = -0.5)
 *         / (|observed| + 0.5 x |profile DPs not seen yet|)
 * (unseen profile DPs weigh half: a sleepy device may simply not have reported them yet);
 * a profile must share >= 2 observed DP ids and reach sim >= 0.34 to vote.
 * Output is a PRIOR for the Bayesian fuser, never a fact; zero TX, never throws, lazy + cached.
 */

const NAME_CAP = Object.freeze({
  temperature: ['measure_temperature', 10], local_temperature: ['measure_temperature', 10], measure_temperature: ['measure_temperature', 10],
  humidity: ['measure_humidity', 1], measure_humidity: ['measure_humidity', 1], battery: ['measure_battery', 1], measure_battery: ['measure_battery', 1],
  illuminance: ['measure_luminance', 1], illuminance_lux: ['measure_luminance', 1], co2: ['measure_co2', 1],
  voltage: ['measure_voltage', 10], current: ['measure_current', 1000], power: ['measure_power', 1], active_power: ['measure_power', 1],
  energy: ['meter_power', 100], produced_energy: ['meter_power.produced', 100],
  occupancy: ['alarm_motion', 1], presence: ['alarm_motion', 1], contact: ['alarm_contact', 1], water_leak: ['alarm_water', 1],
  smoke: ['alarm_smoke', 1], tamper: ['alarm_tamper', 1], battery_low: ['alarm_battery', 1],
  state: ['onoff', 1], state_l1: ['onoff', 1], brightness: ['dim', 1000], position: ['windowcoverings_set', 100],
  current_heating_setpoint: ['target_temperature', 10],
});
const BOOL_CAP = /^(alarm_|onoff)/;
const MIN_SIM = 0.34;
const MIN_SHARED = 2;
const TOP_K = 3;
const MAX_CACHE = 16;

let _index = null;

function divFromConv(conv, dflt) {
  const m = /^div(?:From)?:([0-9.]+)$/.exec(String(conv || ''));
  return m ? Number(m[1]) || dflt : dflt;
}

/** Build (once) [{ dps: Map(dp -> {cap, div, bool}) }] from the catalogue. Injected catalog for tests. */
function buildIndex(catalog) {
  const out = [];
  if (!catalog || !Array.isArray(catalog.profiles)) { return out; }
  for (let pi = 0; pi < catalog.profiles.length && pi < 2000; pi++) {
    const prof = catalog.profiles[pi] || [];
    const cv = (catalog.cv && catalog.cv[pi]) || [];
    const dps = new Map();
    for (let i = 0, j = 0; i + 1 < prof.length; i += 2, j++) {
      const name = catalog.names[prof[i + 1]];
      const nc = NAME_CAP[name];
      const ci = cv[j];
      const conv = Number.isInteger(ci) && ci >= 0 && catalog.convs ? catalog.convs[ci] : null;
      dps.set(prof[i], nc ? { cap: nc[0], div: BOOL_CAP.test(nc[0]) ? 1 : divFromConv(conv, nc[1]), bool: BOOL_CAP.test(nc[0]) || conv === 'bool' } : { cap: null, div: 1, bool: conv === 'bool' });
    }
    if (dps.size) { out.push({ pi, dps }); }
  }
  return out;
}

function index(catalog) {
  if (catalog) { return buildIndex(catalog); }
  if (_index === null) {
    let c = null;
    // P3586: require.cache would pin the raw parsed catalogue forever next to the compact index built from
    // it; the cache entry is dropped once read, so only the index stays (P2915 load-heap gate).
    try { c = require('../zigbee/data/unknown-dp-catalog.json'); } catch (_e) { c = null; }
    try { delete require.cache[require.resolve('../zigbee/data/unknown-dp-catalog.json')]; } catch (_e) { /* not cached */ }
    _index = buildIndex(c);
  }
  return _index;
}

const RANGE = Object.freeze({
  measure_temperature: [-50, 125], measure_humidity: [0, 100], measure_battery: [0, 100], measure_luminance: [0, 200000],
  measure_co2: [0, 10000], measure_voltage: [50, 300], measure_current: [0, 100], measure_power: [-50000, 50000],
  dim: [0, 1], windowcoverings_set: [0, 1], target_temperature: [0, 60],
});

/** Is an observed DP (stats) compatible with a profile row? */
function compatible(s, row) {
  if (!row) { return false; }
  if (s.dt === 1) { return row.bool; }
  if (row.bool) { return s.dt === 1 || (s.dt === 4 && s.max !== null && s.max <= 1); }
  if (!row.cap || s.min === null) { return s.dt === 2 || s.dt === 4; }
  const r = RANGE[row.cap];
  if (!r) { return true; }
  const lo = s.min / row.div; const hi = s.max / row.div;
  return lo >= r[0] && hi <= r[1];
}

class CatalogSimilarityMatcher {
  constructor(opts = {}) { this.idx = index(opts.catalog); this.cache = new Map(); }

  /** stats: [{dp, dt, min, max}] -> [{ pi, sim, shared }] best first. */
  match(stats) {
    const obs = (stats || []).filter((s) => s && Number.isInteger(s.dp));
    if (!obs.length || !this.idx.length) { return []; }
    const key = obs.map((s) => `${s.dp  }:${  s.dt  }:${  s.min  }:${  s.max}`).join('|');
    if (this.cache.has(key)) { return this.cache.get(key); }
    const res = [];
    for (const p of this.idx) {
      let num = 0; let shared = 0;
      for (const s of obs) {
        const row = p.dps.get(s.dp);
        if (!row) { continue; }
        shared++;
        num += compatible(s, row) ? 1 : -0.5;
      }
      // WHY: one shared DP id says little (DP1/DP2 exist in hundreds of profiles) -> need >= 2.
      if (shared < MIN_SHARED) { continue; }
      const unseen = p.dps.size - shared;
      const sim = Math.max(0, num) / (obs.length + 0.5 * unseen);
      if (sim >= MIN_SIM) { res.push({ pi: p.pi, sim: Math.round(sim * 1000) / 1000, shared, profile: p }); }
    }
    res.sort((a, b) => b.sim - a.sim || b.shared - a.shared);
    const top = res.slice(0, TOP_K);
    if (this.cache.size >= MAX_CACHE) { this.cache.delete(this.cache.keys().next().value); }
    this.cache.set(key, top);
    return top;
  }

  /**
   * Sibling vote for one DP: { capability, divisor, p (0..1), support, siblings } | null.
   * p = (vote share of the winning cap/div among matched siblings) x (best similarity).
   */
  hint(stats, dp) {
    const top = this.match(stats);
    const votes = new Map(); let total = 0;
    for (const m of top) {
      const row = m.profile.dps.get(Number(dp));
      if (!row || !row.cap) { continue; }
      const s = (stats || []).find((x) => x.dp === Number(dp));
      if (s && !compatible(s, row)) { continue; }
      const k = `${row.cap  }/${  row.div}`;
      votes.set(k, (votes.get(k) || 0) + m.sim); total += m.sim;
    }
    if (!total) { return null; }
    const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
    const [capability, div] = best[0].split('/');
    return { capability, divisor: Number(div), p: Math.round((best[1] / total) * top[0].sim * 1000) / 1000, support: Math.round(best[1] * 1000) / 1000, siblings: top.length };
  }
}

module.exports = { CatalogSimilarityMatcher, buildIndex, compatible, NAME_CAP, MIN_SIM };
