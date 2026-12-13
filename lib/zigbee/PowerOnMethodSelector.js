'use strict';

/**
 * PowerOnMethodSelector (P3579) - ONE verified power-on method per device.
 *
 * WHY: Gabriel Pedrosa Machado (gpmachado, HomeSuite author) reported on
 * 2026-12-13 that on his pure-ZCL 3-gang wall switch (TS0003 _TZ3000_*, no
 * 0xEF00) the app "sends DP14 and other datapoints alongside the ZCL write,
 * trying several methods at once ... each model answers to one method only".
 * His MIT apps (github.com/gpmachado/com.gpm.novadigital lib/TuyaZclBase.js,
 * lib/ExtendedOnOffCluster.js, lib/TuyaPowerOnStateCluster.js and
 * github.com/gpmachado/com.gpm.tuya docs/FINDINGS.md) use exactly one path per
 * model:
 *   - genOnOff 0x8002 powerOnStateGlobal (enum8, EP1, all gangs at once)
 *   - 0xE001/0xD010 powerOnStateGang (enum8, per endpoint)
 *   - DP14 only on TS0601 (0xEF00) switches.
 * Cross-checked: Z2M tuyaOnOff (powerOnBehavior -> genOnOff 0x8002,
 * powerOnBehavior2 -> manuSpecificTuya_3 0xD010), ZHA zhaquirks/tuya
 * TuyaZBOnOffAttributeCluster (0x8002 power_on_state).
 *
 * Policy:
 *   1. A method remembered in store (p3579_pob_method) is replayed ALONE.
 *   2. Otherwise probe in order, stop at the first accepted write. A read-back
 *      that disagrees moves to the next method; a read-back that agrees (or no
 *      read support) confirms it and it is stored.
 *   3. DP14 (0xEF00) is only a candidate when EF00 is PROVEN on this node: real
 *      DP frame received, pure-DP/preferDp protocol, or TS0601/_TZE identity.
 *      A manifest-declared 61184 cluster object is NOT proof (Homey exposes the
 *      driver's declared clusters as objects).
 */

const STORE_KEY = 'p3579_pob_method';
const EF00_SEEN_KEY = 'p3579_ef00_seen';
const MASK_KEY = 'p3579_pob_masked'; // gitleaks:allow (device store key name, not a secret)
const METHODS = Object.freeze(['onoff_8002', 'e001_d010', 'onoff_4003', 'dp14']);

const RAW = { off: 0, on: 1, memory: 2, previous: 2, laststate: 2, remember: 2, toggle: 2 };

/** 'off'/'on'/'memory'/'previous'/'lastState'/'Remember'/0/1/2/'2' -> 0/1/2 (null when unknown). */
function toRawPowerOn(v) {
  if (v === null || v === undefined || v === '') { return null; }
  if (typeof v === 'number') { return Number.isFinite(v) ? v : null; }
  const s = String(v).trim().toLowerCase();
  if (/^\d+$/.test(s)) { return Number(s); }
  return Object.prototype.hasOwnProperty.call(RAW, s) ? RAW[s] : null;
}

/** Setting/ZCL value ('off'/'on'/'memory'/'previous'/0/1/2) -> Homey power_on_behavior capability value (null when unknown). */
function powerOnToCapability(v) {
  const raw = toRawPowerOn(v);
  return raw === 0 ? 'off' : raw === 1 ? 'on' : raw === 2 ? 'previous' : null;
}

function _protocol(device) {
  return (device && device._protocolInfo) || {};
}

function _store(device, key) {
  try { return typeof device.getStoreValue === 'function' ? device.getStoreValue(key) : undefined; } catch (_e) { return undefined; }
}

function _identity(device) {
  const p = _protocol(device);
  let mfr = p.mfr || '';
  let pid = p.modelId || '';
  try {
    const s = (typeof device.getSettings === 'function' && device.getSettings()) || {};
    mfr = mfr || s.zb_manufacturer_name || '';
    pid = pid || s.zb_model_id || '';
  } catch (_e) { /* optional */ }
  try {
    const d = (typeof device.getData === 'function' && device.getData()) || {};
    mfr = mfr || d.manufacturerName || '';
    pid = pid || d.productId || '';
  } catch (_e) { /* optional */ }
  return { mfr: String(mfr).toUpperCase(), pid: String(pid).toUpperCase() };
}

/** EF00 proven on the physical node (never a manifest cluster stub alone). */
function hasProvenEf00(device) {
  if (!device) { return false; }
  if (device._ef00RxSeenAt || _store(device, EF00_SEEN_KEY) === true) { return true; }
  const p = _protocol(device);
  if (p.isPureTuyaDP === true || p.preferDpTx === true) { return true; }
  if (p.protocol === 'zcl_only' || p.isStandardZCL === true) { return false; }
  const { mfr, pid } = _identity(device);
  return pid.startsWith('TS0601') || mfr.startsWith('_TZE');
}

/** Pure ZCL: detector says ZCL and no EF00 frame was ever seen. */
function isPureZcl(device) {
  const p = _protocol(device);
  return (p.protocol === 'zcl_only' || p.isStandardZCL === true) && !hasProvenEf00(device);
}

function candidateMethods(device, { gangCount = 1 } = {}) {
  const p = _protocol(device);
  if (p.isPureTuyaDP === true) { return ['dp14']; }
  // Genuine Tuya MCU / hybrid-prefer-DP nodes keep DP14 first (intelligent detection untouched).
  if (p.preferDpTx === true) { return ['dp14', 'onoff_8002', 'e001_d010', 'onoff_4003']; }
  // Multi-gang: the global 0x8002 covers every gang in one write (gpmachado
  // TuyaZclBase power_on_global); the manifest often declares 0xE001 on EP1 only.
  const zcl = ['onoff_8002', 'e001_d010', 'onoff_4003'];
  void gangCount;
  return hasProvenEf00(device) ? [...zcl, 'dp14'] : zcl;
}

function _isUnsupported(err) {
  const m = String((err && err.message) || err || '').toUpperCase();
  return /UNSUPPORTED|UNSUP_|NOT_FOUND|INVALID_DATA_TYPE|NOT A VALID ATTRIBUTE|READ_ONLY/.test(m);
}

/**
 * @param {object} device  Homey device (UnifiedSwitchBase)
 * @param {string|number} mode 'off'|'on'|'memory'|'previous'
 * @param {object} io { write(method, raw) -> Promise<boolean>, readBack(method) -> Promise<number|null> }
 */
async function applyPowerOn(device, mode, io, { reason = 'settings', gangCount = 1 } = {}) {
  const raw = toRawPowerOn(mode);
  const value = raw === null ? 2 : raw;
  const tried = [];
  const stored = _store(device, STORE_KEY);
  const storedMethod = stored && typeof stored === 'object' ? stored.method : stored;
  // Incoherence masking: a method whose read-back contradicted the written value is skipped
  // (kept last as a final resort), never globally disabled.
  const maskedRaw = _store(device, MASK_KEY);
  const masked = Array.isArray(maskedRaw) ? maskedRaw : [];
  let order = candidateMethods(device, { gangCount });
  order = [...order.filter((m) => !masked.includes(m)), ...order.filter((m) => masked.includes(m))];
  if (storedMethod && METHODS.includes(storedMethod)
    && (storedMethod !== 'dp14' || hasProvenEf00(device))) {
    order = [storedMethod, ...order.filter((m) => m !== storedMethod)];
  }
  for (const method of order) {
    let accepted = false;
    try {
      accepted = !!await io.write(method, value);
    } catch (err) {
      tried.push(`${method}:${_isUnsupported(err) ? 'unsupported' : 'error'}`);
      continue;
    }
    if (!accepted) { tried.push(`${method}:absent`); continue; }
    let rb = null;
    try { rb = io.readBack ? toRawPowerOn(await io.readBack(method)) : null; } catch (_e) { rb = null; }
    if (rb !== null && rb !== value) {
      tried.push(`${method}:readback=${rb}`);
      if (!masked.includes(method)) {
        masked.push(method);
        try { await Promise.resolve(device.setStoreValue && device.setStoreValue(MASK_KEY, masked)).catch(() => {}); } catch (_e) { /* soft */ }
      }
      continue;
    }
    const verified = rb === value;
    if (verified && masked.includes(method)) {
      const left = masked.filter((m) => m !== method);
      try { await Promise.resolve(device.setStoreValue && device.setStoreValue(MASK_KEY, left)).catch(() => {}); } catch (_e) { /* soft */ }
    }
    tried.push(`${method}:ok${verified ? '+rb' : ''}`);
    if (method !== 'dp14' || hasProvenEf00(device)) {
      try {
        if (typeof device.setStoreValue === 'function' && storedMethod !== method) {
          await Promise.resolve(device.setStoreValue(STORE_KEY, { method, verified, at: Date.now() })).catch(() => {});
        }
      } catch (_e) { /* store optional */ }
    }
    return { method, verified, value, tried, reason };
  }
  // Remembered method stopped working (firmware swap / re-pair): forget it.
  if (storedMethod) {
    try { await Promise.resolve(device.unsetStoreValue && device.unsetStoreValue(STORE_KEY)).catch(() => {}); } catch (_e) { /* soft */ }
  }
  return { method: null, verified: false, value, tried, reason };
}

/** Called from the EF00 RX path: a real DP frame proves 0xEF00 on the node. */
function markEf00Seen(device) {
  if (!device || device._ef00RxSeenAt) { return; }
  device._ef00RxSeenAt = Date.now();
  try { Promise.resolve(device.setStoreValue && device.setStoreValue(EF00_SEEN_KEY, true)).catch(() => {}); } catch (_e) { /* soft */ }
}

module.exports = {
  STORE_KEY,
  EF00_SEEN_KEY,
  MASK_KEY,
  METHODS,
  toRawPowerOn,
  powerOnToCapability,
  hasProvenEf00,
  isPureZcl,
  candidateMethods,
  applyPowerOn,
  markEf00Seen,
};
