'use strict';

/**
 * P3578 UserOverrides - user-editable DP type / range / scale overrides + feedback (t1162u).
 *
 * Precedence (highest first):
 *   1. device level : device store/setting 'iot_dp_overrides' (JSON) and app setting
 *                     iot_inference_overrides_v1.devices[deviceId]
 *   2. app level    : iot_inference_overrides_v1.models['<mfr>|<pid>'] then models['*|<pid>']
 *   3. confirmed driver profile (the driver code itself)
 *   4. inferred hypothesis (DpHypothesisClassifier)
 * An override rule: { dp, capability, datatype?, divisor?, multiplier?, offset?, min?, max?, step?,
 *                     decimals?, units?, invert?, map?, disabled? } (w35l3y Personal Tuya Devices model:
 *                     DP number + type + rate/divisor + range, editable by the user). min / max / step /
 *                     decimals / units also drive the capability UI options (CapabilityOptionsSync). Invalid rules are rejected with a reason, never applied.
 * WHY no manifest setting on 479 drivers: app.json budget (3,229,468 bytes). Drivers that declare the
 * 'iot_dp_overrides' text setting (default "") get it parsed by the TuyaZigbeeDevice onSettings wrap;
 * every device can be edited from the app settings page through the API.
 * Pure module, zero requires outside lib/intelligence, never throws.
 */

const { DT_NAME } = require('./constants');

const OVERRIDES_KEY = 'iot_inference_overrides_v1';
const FEEDBACK_KEY = 'iot_inference_feedback_v1';
const DEVICE_KEY = 'iot_dp_overrides';
const MAX_RULES = 32;
const MAX_FEEDBACK = 200;
const CAP_RE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)?$/;

function num(v) { return typeof v === 'number' && Number.isFinite(v); }

/** Validate one rule. Returns { ok, rule?, error? }. */
function validateRule(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return { ok: false, error: 'rule must be an object' }; }
  const dp = Number(raw.dp);
  if (!Number.isInteger(dp) || dp < 0 || dp > 255) { return { ok: false, error: 'dp must be an integer 0..255' }; }
  const rule = { dp };
  if (raw.disabled === true) { rule.disabled = true; }
  if (raw.capability !== undefined) {
    if (typeof raw.capability !== 'string' || raw.capability.length > 64 || !CAP_RE.test(raw.capability)) { return { ok: false, error: 'invalid capability id' }; }
    rule.capability = raw.capability;
  } else if (!rule.disabled) { return { ok: false, error: 'capability required unless disabled' }; }
  if (raw.datatype !== undefined) {
    const t = String(raw.datatype).toLowerCase();
    if (!DT_NAME.includes(t)) { return { ok: false, error: `datatype must be one of ${  DT_NAME.join('/')}` }; }
    rule.datatype = t;
  }
  for (const k of ['divisor', 'multiplier', 'offset', 'min', 'max', 'step', 'decimals']) {
    if (raw[k] === undefined || raw[k] === null || raw[k] === '') { continue; }
    if (!num(raw[k])) { return { ok: false, error: `${k  } must be a finite number` }; }
    rule[k] = raw[k];
  }
  if (rule.divisor === 0) { return { ok: false, error: 'divisor must not be 0' }; }
  if (rule.multiplier === 0) { return { ok: false, error: 'multiplier must not be 0' }; }
  if (num(rule.min) && num(rule.max) && rule.min > rule.max) { return { ok: false, error: 'min > max' }; }
  if (rule.step !== undefined && !(rule.step > 0)) { return { ok: false, error: 'step must be > 0' }; }
  if (rule.decimals !== undefined && !(Number.isInteger(rule.decimals) && rule.decimals >= 0 && rule.decimals <= 4)) { return { ok: false, error: 'decimals must be an integer 0..4' }; }
  if (raw.units !== undefined && raw.units !== '') {
    if (typeof raw.units !== 'string' || raw.units.length > 12 || [...raw.units].some((ch) => ch.charCodeAt(0) < 32)) { return { ok: false, error: 'units must be a short label (<= 12 chars)' }; }
    rule.units = raw.units;
  }
  if (raw.invert !== undefined) {
    if (typeof raw.invert !== 'boolean') { return { ok: false, error: 'invert must be boolean' }; }
    if (raw.invert) { rule.invert = true; }
  }
  if (raw.map !== undefined) {
    if (!raw.map || typeof raw.map !== 'object' || Array.isArray(raw.map) || Object.keys(raw.map).length > 32) { return { ok: false, error: 'map must be an object (<= 32 entries)' }; }
    const m = {};
    for (const [k, v] of Object.entries(raw.map)) {
      if (!(typeof v === 'boolean' || num(v) || (typeof v === 'string' && v.length <= 32))) { return { ok: false, error: 'map values must be bool/number/short string' }; }
      m[String(k).slice(0, 16)] = v;
    }
    rule.map = m;
  }
  return { ok: true, rule };
}

/** Parse a list (array, JSON string, or { rules: [] }). Returns { rules, errors }. */
function parseRules(input) {
  const errors = [];
  let list = input;
  if (list === undefined || list === null || list === '') { return { rules: [], errors }; }
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch (_e) { return { rules: [], errors: ['invalid JSON'] }; }
  }
  if (list && !Array.isArray(list) && Array.isArray(list.rules)) { list = list.rules; }
  if (!Array.isArray(list)) { list = [list]; }
  const rules = [];
  for (const r of list.slice(0, MAX_RULES)) {
    const v = validateRule(r);
    if (v.ok) { rules.push(v.rule); } else { errors.push(`dp ${  r && r.dp  }: ${  v.error}`); }
  }
  if (list.length > MAX_RULES) { errors.push(`only the first ${  MAX_RULES  } rules are kept`); }
  return { rules, errors };
}

function safeGet(fn) { try { return fn(); } catch (_e) { return undefined; } }

function identity(device) {
  const s = (k) => safeGet(() => device.getSetting(k)) || safeGet(() => device.getStoreValue(k)) || null;
  const data = safeGet(() => device.getData()) || {};
  const mfr = String(s('zb_manufacturer_name') || data.manufacturerName || '');
  const pid = String(s('zb_model_id') || s('zb_product_id') || data.productId || data.modelId || '').toUpperCase();
  let drv = null;
  drv = safeGet(() => device.driver && (device.driver.id || (device.driver.manifest && device.driver.manifest.id))) || null;
  const id = safeGet(() => device.getId()) || (data && data.id) || null;
  return { mfr, pid, drv, id, model: `${mfr  }|${  pid}` };
}

function appSettings(device) { return safeGet(() => device.homey.settings) || null; }

/** Rules for one device, highest precedence first, deduplicated per dp. */
function resolveRules(device, opts = {}) {
  const out = new Map();
  const add = (rules, source) => { for (const r of rules) { if (!out.has(r.dp)) { out.set(r.dp, Object.assign({ source }, r)); } } };
  const ident = identity(device);
  add(parseRules(safeGet(() => device.getSetting(DEVICE_KEY))).rules, 'device-setting');
  add(parseRules(safeGet(() => device.getStoreValue(DEVICE_KEY))).rules, 'device-store');
  const st = opts.appOverrides !== undefined ? opts.appOverrides : safeGet(() => appSettings(device).get(OVERRIDES_KEY));
  if (st && typeof st === 'object') {
    if (ident.id && st.devices && st.devices[ident.id]) { add(parseRules(st.devices[ident.id]).rules, 'app-device'); }
    if (st.models) {
      if (st.models[ident.model]) { add(parseRules(st.models[ident.model]).rules, 'app-model'); }
      if (ident.pid && st.models[`*|${  ident.pid}`]) { add(parseRules(st.models[`*|${  ident.pid}`]).rules, 'app-model-pid'); }
    }
  }
  return out;
}

/**
 * Convert a raw DP value through a rule. Returns { ok, value?, reason? }.
 */
function applyRule(rule, raw) {
  if (!rule || rule.disabled) { return { ok: false, reason: 'disabled' }; }
  let v = raw;
  if (rule.map) {
    const k = String(typeof raw === 'boolean' ? raw ? 1 : 0 : raw);
    if (!(k in rule.map)) { return { ok: false, reason: 'value not in map' }; }
    v = rule.map[k];
  }
  const t = rule.datatype || (typeof v === 'boolean' ? 'bool' : typeof v === 'number' ? 'value' : typeof v === 'string' ? 'string' : 'raw');
  if (t === 'bool' || typeof v === 'boolean') {
    let b = v === true || v === 1 || v === '1' || v === 'true';
    if (typeof v === 'number' && v !== 0) { b = true; }
    if (rule.invert) { b = !b; }
    return { ok: true, value: b };
  }
  if (t === 'string') { return { ok: true, value: String(v).slice(0, 128) }; }
  if (t === 'raw' || t === 'bitmap') { return { ok: false, reason: 'raw/bitmap needs a map' }; }
  let n = Number(v);
  if (!Number.isFinite(n)) { return { ok: false, reason: 'not numeric' }; }
  if (num(rule.multiplier)) { n *= rule.multiplier; }
  if (num(rule.divisor)) { n /= rule.divisor; }
  if (num(rule.offset)) { n += rule.offset; }
  if (rule.invert && num(rule.min) && num(rule.max)) { n = rule.min + rule.max - n; }
  n = Math.round(n * 1000) / 1000;
  if ((num(rule.min) && n < rule.min) || (num(rule.max) && n > rule.max)) { return { ok: false, reason: 'out of range' }; }
  return { ok: true, value: n };
}

// ---- privacy-safe export ------------------------------------------------------------------

const SENSITIVE_KEY = /(ieee|mac|key|token|secret|password|passwd|email|mail|ssid|ip_?addr|address|uuid|deviceid|^id$|user|owner|homey_?id|cloud)/i;
const IEEE_RE = /\b(?:0x)?[0-9a-f]{16}\b|\b(?:[0-9a-f]{2}[:-]){7}[0-9a-f]{2}\b|\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const HEX_KEY_RE = /\b[0-9a-f]{32,}\b/gi;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function scrubString(s) {
  return String(s).replace(EMAIL_RE, '[email]').replace(UUID_RE, '[id]').replace(HEX_KEY_RE, '[key]').replace(IEEE_RE, '[addr]');
}

/** Deep copy without sensitive keys / values. Depth and size bounded. */
function anonymize(value, depth = 0) {
  if (depth > 8) { return null; }
  if (value === null || value === undefined) { return value === undefined ? null : null; }
  if (typeof value === 'string') { return scrubString(value).slice(0, 256); }
  if (typeof value === 'number' || typeof value === 'boolean') { return value; }
  if (Array.isArray(value)) { return value.slice(0, 200).map((x) => anonymize(x, depth + 1)); }
  if (typeof value === 'object') {
    if (typeof value.length === 'number' && typeof value.readUInt8 === 'function') { return `[buffer ${  value.length  }B]`; }
    const o = {};
    for (const [k, v] of Object.entries(value).slice(0, 200)) {
      if (SENSITIVE_KEY.test(k)) { continue; }
      o[scrubString(k).slice(0, 64)] = anonymize(v, depth + 1);
    }
    return o;
  }
  return null;
}

/** Append feedback (bounded ring). verdict: confirm | reject | correct. */
function makeFeedbackEntry(ident, body, now = Date.now()) {
  const verdict = String(body && body.verdict || '');
  if (!['confirm', 'reject', 'correct'].includes(verdict)) { return { ok: false, error: 'verdict must be confirm/reject/correct' }; }
  const dp = Number(body.dp);
  if (!Number.isInteger(dp) || dp < 0 || dp > 255) { return { ok: false, error: 'dp must be an integer 0..255' }; }
  const entry = { ts: now, model: ident.model, driver: ident.drv, dp, verdict };
  if (body.capability !== undefined) {
    if (typeof body.capability !== 'string' || !CAP_RE.test(body.capability)) { return { ok: false, error: 'invalid capability id' }; }
    entry.capability = body.capability;
  }
  if (num(body.divisor)) { entry.divisor = body.divisor; }
  if (verdict === 'correct') {
    const v = validateRule(Object.assign({ dp }, body.override || {}));
    if (!v.ok) { return { ok: false, error: v.error }; }
    entry.override = v.rule;
  }
  if (typeof body.note === 'string') { entry.note = scrubString(body.note).slice(0, 200); }
  return { ok: true, entry };
}

function pushFeedback(store, entry) {
  const st = store && typeof store === 'object' && Array.isArray(store.entries) ? store : { v: 1, entries: [] };
  st.entries.push(entry);
  while (st.entries.length > MAX_FEEDBACK) { st.entries.shift(); }
  return st;
}

module.exports = {
  OVERRIDES_KEY, FEEDBACK_KEY, DEVICE_KEY, MAX_RULES, MAX_FEEDBACK,
  validateRule, parseRules, resolveRules, applyRule, identity, anonymize, scrubString, makeFeedbackEntry, pushFeedback,
};
