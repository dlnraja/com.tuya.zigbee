'use strict';

/**
 * P3578 CapabilityOptionsSync - user range / UI options follow the override at runtime (t1163u).
 *
 * Homey SDK3 distinction (apps.developer.homey.app, Athom):
 *  - driver settings (driver.settings.compose.json: type / min / max) are STATIC manifest data;
 *  - capability options (min, max, step, decimals, units, title) are per device and CAN change at
 *    runtime with Device#setCapabilityOptions(capabilityId, options) / getCapabilityOptions
 *    (apps-sdk-v3.developer.homey.app/Device.html; community.homey.app/t/74102 and /t/49400).
 * The call is expensive (re-initialises the device's Flow cards) -> merged write ({...current, ...})
 * only when something differs, same read-back / merge pattern as P3572 CapabilityOptionCards
 * (clean-room idea of Arie J. Godschalk's Device Capabilities app, forum topic 43287).
 * Originals are kept in store 'iot_cap_opts_orig' and restored when the rule disappears.
 * Never changes the capability id / class / value: HomeKit / Siri mappings are untouched.
 */

const ORIG_KEY = 'iot_cap_opts_orig';
const KEYS = ['min', 'max', 'step', 'decimals', 'units'];
// WHY: dim / windowcoverings_set are 0..1 by SDK contract; booleans have no range.
const RANGE_CAP = /^(measure_[a-z0-9_]+|meter_[a-z0-9_]+|target_[a-z0-9_]+)(\.[a-z0-9_]+)?$/;

function safe(fn, d) { try { return fn(); } catch (_e) { return d; } }

function wanted(rule) {
  const o = {};
  if (!rule || rule.disabled || !rule.capability || !RANGE_CAP.test(rule.capability)) { return null; }
  for (const k of KEYS) { if (rule[k] !== undefined) { o[k] = rule[k]; } }
  return Object.keys(o).length ? o : null;
}

const queues = new WeakMap();

// WHY: both user controls write whole option objects; serialise them per device so one
// cannot write back a stale copy and erase the other's change.
function coordinate(device, fn) {
  if (!device || typeof device !== 'object') { return fn(); }
  const prev = queues.get(device);
  const p = prev ? prev.then(fn, fn) : (async () => fn())();
  const tail = p.then(() => {}, () => {});
  queues.set(device, tail);
  tail.then(() => { if (queues.get(device) === tail) { queues.delete(device); } });
  return p;
}

function flowOption(device, cap, key) {
  if (key !== 'decimals' && key !== 'units') { return null; }
  const s = safe(() => device.getStoreValue('p3572_cap_opts'), null);
  const e = s && typeof s === 'object' && s[cap] && s[cap][key];
  return e && typeof e === 'object' && e.v !== undefined ? e : null;
}

function activeRuleOption(device, cap, key) {
  try {
    if ((key !== 'decimals' && key !== 'units') || !RANGE_CAP.test(cap)) { return undefined; }
    const orig = safe(() => device.getStoreValue(ORIG_KEY), null);
    if (!orig || !orig[cap]) { return undefined; }
    const e = device._iotInference;
    const rules = e && e.rulesCache ? e.rulesCache.map
      : e && typeof e.rules === 'function' ? e.rules()
        : require('./UserOverrides').resolveRules(device);
    let value;
    for (const r of rules instanceof Map ? rules.values() : []) {
      const w = wanted(r);
      if (w && r.capability === cap && w[key] !== undefined) { value = w[key]; }
    }
    return value;
  } catch (_e) { return undefined; }
}

function same(a, b) { return JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b); }

/**
 * Apply the UI options of every rule (Map dp -> rule) and restore capabilities no rule covers anymore.
 * Returns a Promise<{ applied: string[], restored: string[] }>. Never throws.
 */
async function applyCapabilityOptions(device, rules) {
  const res = { applied: [], restored: [] };
  try {
    if (!device || typeof device.setCapabilityOptions !== 'function') { return res; }
    const orig = Object.assign({}, safe(() => device.getStoreValue(ORIG_KEY), null) || {});
    const want = new Map();
    for (const r of rules instanceof Map ? rules.values() : []) {
      const w = wanted(r);
      if (w && safe(() => device.hasCapability(r.capability), false)) { want.set(r.capability, Object.assign(want.get(r.capability) || {}, w)); }
    }
    let dirty = false;
    for (const [cap, w] of want) {
      const cur = safe(() => device.getCapabilityOptions(cap), null) || {};
      if (!orig[cap]) {
        orig[cap] = {};
        for (const k of KEYS) {
          const f = flowOption(device, cap, k);
          if (f) { orig[cap][k] = f.orig === undefined ? null : f.orig; }
          else { orig[cap][k] = cur[k] === undefined ? null : cur[k]; }
        }
        dirty = true;
      }
      // WHY: the display Flow action is a direct per-capability choice; reset returns to this rule.
      const effective = Object.assign({}, w);
      for (const k of ['decimals', 'units']) {
        const f = flowOption(device, cap, k);
        if (f) { effective[k] = f.v; }
      }
      if (KEYS.every((k) => effective[k] === undefined || same(cur[k], effective[k]))) { continue; }
      await device.setCapabilityOptions(cap, Object.assign({}, cur, effective));
      res.applied.push(cap);
    }
    for (const cap of Object.keys(orig)) {
      if (want.has(cap)) { continue; }
      if (safe(() => device.hasCapability(cap), false)) {
        const cur = safe(() => device.getCapabilityOptions(cap), null) || {};
        const next = Object.assign({}, cur);
        for (const k of KEYS) {
          const f = flowOption(device, cap, k);
          if (f) { next[k] = f.v; }
          else if (orig[cap][k] === null) { delete next[k]; }
          else { next[k] = orig[cap][k]; }
        }
        if (KEYS.some((k) => !same(cur[k], next[k]))) { await device.setCapabilityOptions(cap, next); res.restored.push(cap); }
      }
      delete orig[cap]; dirty = true;
    }
    if (dirty) { const p = safe(() => device.setStoreValue(ORIG_KEY, orig), null); if (p && typeof p.catch === 'function') { p.catch(() => {}); } }
  } catch (_e) { /* never blocks */ }
  return res;
}

function syncCapabilityOptions(device, rules) {
  return coordinate(device, () => applyCapabilityOptions(device, rules));
}

module.exports = { syncCapabilityOptions, coordinate, activeRuleOption, ORIG_KEY, RANGE_CAP };
