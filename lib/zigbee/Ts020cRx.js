'use strict';

/**
 * P3401: TS020C PIR sensor - parallel RX next to the IAS path (forum 140352 #2275/#2277).
 *
 * WHY: on TS020C the occupancy can come as Tuya datapoint 1 instead of (or as well as) the IAS
 * zone alarm, and the illuminance only comes as attribute 57345 (0xE001) on cluster 0xE002
 * (manuSpecificTuya2). The driver only listened to IAS, so motion could stay silent.
 *
 * Source (facts only, rewritten): Koenkk/zigbee-herdsman-converters src/devices/tuya.ts @9bb230d,
 * model "TS020C" (zigbeeModel TS020C, any manufacturer): fz.ias_occupancy_alarm_1 + tuyaBase dp,
 * DP1 occupancy trueFalse0 (0 = occupied), DP4 battery raw %, DP12 illuminance raw
 * ("doesn't work" upstream, kept as a harmless fallback), fzLocal.ts020cIlluminance reads
 * manuSpecificTuya2 attributeReport key 57345.
 *
 * Receive only: nothing is written to the device (sleepy end device, no query storm).
 * Locked to productId TS020C so other pir_sensor_2 couples (TS0601 radars use DP1 with the
 * opposite polarity) are never touched.
 */

const PID = 'TS020C';

function productIdOf(device) {
  try {
    return String(
      // WHY(P3439): Homey's real key is zb_product_id (zb_model_id is never set by Homey).
      (device.getSetting && device.getSetting('zb_product_id'))
      || (device.getData && device.getData() && device.getData().productId)
      || (device.getSetting && device.getSetting('zb_model_id'))
      || (device.getStoreValue && device.getStoreValue('zb_model_id'))
      || '',
    ).trim().toUpperCase();
  } catch (_e) {
    return '';
  }
}

function isTs020c(device) {
  return productIdOf(device) === PID;
}

function _num(v) {
  if (typeof v === 'boolean') { return v ? 1 : 0; }
  if (Buffer.isBuffer(v)) {
    if (v.length === 0) { return NaN; }
    return v.length === 1 ? v[0] : v.readUIntBE(0, Math.min(v.length, 4));
  }
  return Number(v);
}

/** DP -> { capability, value } or null (unknown DP / undecodable value: never guessed). */
function decodeDp(dp, value) {
  const n = _num(value);
  if (!Number.isFinite(n)) { return null; }
  switch (Number(dp)) {
    case 1: return { capability: 'alarm_motion', value: n === 0 };
    case 4: return { capability: 'measure_battery', value: Math.max(0, Math.min(100, n)) };
    case 12: return { capability: 'measure_luminance', value: Math.max(0, n) };
    default: return null;
  }
}

function findE002(zclNode) {
  const eps = zclNode && zclNode.endpoints;
  if (!eps) { return null; }
  for (const ep of Object.keys(eps)) {
    const c = eps[ep] && eps[ep].clusters;
    const e = c && (c.tuyaE002 || c[0xE002] || c['57346']);
    if (e && typeof e.on === 'function') { return e; }
  }
  return null;
}

function _set(device, cap, value) {
  try {
    const run = () => {
      const fn = typeof device.safeSetCapabilityValue === 'function'
        ? device.safeSetCapabilityValue.bind(device) : device.setCapabilityValue.bind(device);
      const p = fn(cap, value);
      return p && typeof p.catch === 'function' ? p.catch(() => {}) : p;
    };
    if (typeof device.hasCapability === 'function' && !device.hasCapability(cap)) {
      // WHY: measure_luminance is not in the pir_sensor_2 manifest; add it only once a TS020C
      // really reported a lux value (other couples keep their capability list unchanged).
      if (cap !== 'measure_luminance' || typeof device.addCapability !== 'function') { return; }
      Promise.resolve(device.addCapability(cap)).then(run).catch(() => {});
      return;
    }
    run();
  } catch (_e) { /* never break RX */ }
}

/**
 * P3438 (forum 140352 #2277, ZHA quirks #5709): TS020C stays silent until it got the Tuya
 * "magic packet" (genBasic read incl. 0xFFFE). Z2M tuyaBase runs configureMagicPacket and the
 * ZHA quirk that made _TZ3250_n8vj4qkh / _TZ3250_int1a7ht report motion is an EnchantedDevice.
 * WHY: sleepy end device, so the handshake goes out only when the node is awake: once right
 * after init (pairing just happened, node still awake) and, if that did not get through, on
 * the first frame we receive from it. TuyaMagicPacket keeps its 6 h cooldown (no TX storm).
 * @returns {boolean} true when a handshake was started
 */
function noteWake(device, zclNode, why = 'rx') {
  try {
    if (!device || !isTs020c(device)) { return false; }
    // P3468: every real frame (why !== 'init' / 'retry') proves the node is awake.
    if (why !== 'init' && why !== 'retry') {
      noteRx(device);
      healOnRx(device);
      enrollOnWake(device, zclNode || device.zclNode);
      readMeasurementsOnWake(device, zclNode || device.zclNode);
    }
    if (device._p3438Ts020cMagicOk || device._p3438Ts020cMagicBusy) { return false; }
    const node = zclNode || device.zclNode;
    if (!node) { return false; }
    device._p3438Ts020cMagicBusy = true;
    const { sendTuyaMagicPacket } = require('./TuyaMagicPacket');
    Promise.resolve(sendTuyaMagicPacket(device, node, 1, { force: true }))
      .then((ok) => {
        device._p3438Ts020cMagicOk = ok === true;
        try { device.log?.(`[P3438-TS020C] magic packet on ${why}: ${ok === true ? 'ok' : 'not delivered'}`); } catch (_e) { /* log only */ }
      })
      .catch(() => {})
      .then(() => {
        device._p3438Ts020cMagicBusy = false;
        // P3480: handshake not delivered (node asleep) -> bounded retry, see scheduleMagicRetry.
        if (!device._p3438Ts020cMagicOk) { scheduleMagicRetry(device, node); }
      });
    return true;
  } catch (_e) {
    return false;
  }
}

/**
 * P3480 (forum 140352 #2298, TFD_Home, second unit "motion always active + warning triangle").
 * WHY: ZHA quirks #5709 (nquzaima, _TZ3250_n8vj4qkh): the unit sends no frame at all until it got
 * the Tuya magic packet. A sleepy node only hears it while it is awake, and a unit that never
 * sent a frame (so noteWake never ran) would never get it: deadlock. After a failed handshake
 * we retry on a slow, bounded schedule (a delivery can only succeed while the node polls its
 * parent). No DP query, no cluster write other than the basic read already used by P3438.
 */
const MAGIC_RETRY_DELAYS_MS = [10 * 60 * 1000, 30 * 60 * 1000, 2 * 60 * 60 * 1000, 6 * 60 * 60 * 1000, 6 * 60 * 60 * 1000, 6 * 60 * 60 * 1000];

function scheduleMagicRetry(device, zclNode) {
  try {
    if (!device || device._destroyed || device._p3480RetryTimer) { return false; }
    const i = device._p3480RetryCount || 0;
    if (i >= MAGIC_RETRY_DELAYS_MS.length) { return false; }
    const t = require('../utils/safe-timers');
    device._p3480RetryTimer = t.safeSetTimeout(device, () => {
      device._p3480RetryTimer = null;
      device._p3480RetryCount = i + 1;
      if (!device._destroyed && !device._p3438Ts020cMagicOk) { noteWake(device, zclNode || device.zclNode, 'retry'); }
    }, MAGIC_RETRY_DELAYS_MS[i]);
    if (device._p3480RetryTimer && typeof device._p3480RetryTimer.unref === 'function') { device._p3480RetryTimer.unref(); }
    return true;
  } catch (_e) {
    return false;
  }
}

/**
 * P3480: a real frame proves the node is reachable. If an earlier read/write failure left the
 * device flagged "not reachable" (ErrorClassifier) or with a stale warning of ours, clear it.
 * Only those messages are touched; a battery or wrong-driver warning of another origin stays.
 */
const STALE_FLAG_RE = /not reachable|unreachable|no messages received|Device disconnected/i;

function healOnRx(device) {
  try {
    if (!device || typeof device.getAvailable !== 'function') { return false; }
    let healed = false;
    if (device.getAvailable() === false) {
      const why = typeof device.getUnavailableReason === 'function' ? String(device.getUnavailableReason() || '') : '';
      if (!why || STALE_FLAG_RE.test(why)) {
        const p = typeof device.setAvailable === 'function' ? device.setAvailable() : null;
        if (p && typeof p.catch === 'function') { p.catch(() => {}); }
        healed = true;
      }
    }
    const warn = typeof device.getWarning === 'function' ? String(device.getWarning() || '') : '';
    if (warn && STALE_FLAG_RE.test(warn) && typeof device.unsetWarning === 'function') {
      const p = device.unsetWarning();
      if (p && typeof p.catch === 'function') { p.catch(() => {}); }
      healed = true;
    }
    if (healed) { try { device.log?.('[P3480-TS020C] frame received: stale unavailable/warning cleared'); } catch (_e) { /* log only */ } }
    return healed;
  } catch (_e) {
    return false;
  }
}

/**
 * P3480: enroll on wake. An IAS node that is not enrolled never sends zone status. Once per
 * boot, on the first real frame (node awake), read zoneState and only when it is not enrolled
 * write the real coordinator IEEE (never a zero/fake one, ZoneStatusRx.writeCieAddress) and
 * send one enroll response. Nothing is sent at boot, nothing when already enrolled.
 */
function enrollOnWake(device, zclNode) {
  try {
    if (!device || !isTs020c(device) || device._p3480EnrollTried) { return false; }
    const ias = require('./ZoneStatusRx').findIasZone(zclNode);
    if (!ias || typeof ias.readAttributes !== 'function') { return false; }
    device._p3480EnrollTried = true;
    Promise.resolve()
      .then(() => ias.readAttributes(['zoneState']))
      .then(async (st) => {
        const z = st && st.zoneState;
        if (z === 'enrolled' || z === 1) { return; }
        try { await require('./ZoneStatusRx').writeCieAddress(device, ias); } catch (_e) { /* soft */ }
        if (typeof ias.zoneEnrollResponse === 'function') {
          await ias.zoneEnrollResponse({ enrollResponseCode: 0, zoneId: 10 });
        }
        try { device.log?.(`[P3480-TS020C] IAS zoneState=${z} on wake: CIE written + enroll response sent`); } catch (_e) { /* log only */ }
      })
      .catch((e) => { try { device.log?.(`[P3480-TS020C] enroll on wake skipped: ${e && e.message}`); } catch (_e) { /* log only */ } });
    return true;
  } catch (_e) {
    return false;
  }
}

/**
 * P3468 (forum 140352 #2298, TFD_Home): "motion only, no temperature or anything".
 * WHY: the TS020C node descriptor lists temperatureMeasurement (0x0402) and relativeHumidity
 * (0x0405) on endpoint 1 (ZHA quirks #5709 signature for _TZ3250_int1a7ht, and the
 * _TZ3250_n8vj4qkh quirk signature in the same thread), but pir_sensor_2 had no
 * measure_temperature / measure_humidity and nothing listened to those clusters, so any value
 * the sensor sent was dropped. On the units tested upstream these clusters stay silent or
 * answer 0 (dummy), so nothing is created up front: the capability is added only when a
 * plausible real value arrives (report or read answer). Exact couples only.
 * Dummy filter: 0x8000 / 0xFFFF are the ZCL "invalid" values; raw 0 for both is what the
 * dummy clusters answer (Z2M discussion #28386: temperature 0, humidity 0), so raw 0 is
 * never published (a real 0.00 degC / 0.00 %RH reading is the accepted loss).
 */
const MEAS_COUPLES = new Set(['_tz3250_n8vj4qkh', '_tz3250_int1a7ht']);
const MEAS_READ_COOLDOWN_MS = 6 * 60 * 60 * 1000;
// WHY: TS020C hold time is at most 120 s (Z2M hold_time enum 10/30/60/120). A motion state
// with no frame at all from the node for 30 min (15x that) is a missed "clear", not motion.
const STALE_MOTION_MS = 30 * 60 * 1000;

function manufacturerOf(device) {
  try {
    return String(
      (device.getSetting && device.getSetting('zb_manufacturer_name'))
      || (device.getData && device.getData() && device.getData().manufacturerName)
      || (device.getStoreValue && device.getStoreValue('zb_manufacturer_name'))
      || '',
    ).trim().toLowerCase();
  } catch (_e) {
    return '';
  }
}

function isMeasCouple(device) {
  return isTs020c(device) && MEAS_COUPLES.has(manufacturerOf(device));
}

/** int16 hundredths of degC -> degC, or null for invalid / dummy / out of range. */
function decodeTemperature(raw) {
  const n = _num(raw);
  if (!Number.isFinite(n)) { return null; }
  let v = n;
  if (v > 0x7FFF && v <= 0xFFFF) { v -= 0x10000; }
  if (v === -0x8000 || v === 0) { return null; }
  if (v < -4000 || v > 8000) { return null; }
  return Math.round(v) / 100;
}

/** uint16 hundredths of %RH -> %RH, or null for invalid / dummy / out of range. */
function decodeHumidity(raw) {
  const n = _num(raw);
  if (!Number.isFinite(n)) { return null; }
  if (n === 0xFFFF || n <= 0 || n > 10000) { return null; }
  return Math.round(n) / 100;
}

function findCluster(zclNode, names) {
  const eps = zclNode && zclNode.endpoints;
  if (!eps) { return null; }
  for (const ep of Object.keys(eps)) {
    const c = eps[ep] && eps[ep].clusters;
    if (!c) { continue; }
    for (const n of names) {
      if (c[n] && typeof c[n].on === 'function') { return c[n]; }
    }
  }
  return null;
}

const MEAS = [
  { cap: 'measure_temperature', names: ['temperatureMeasurement', 'msTemperatureMeasurement'], decode: decodeTemperature },
  { cap: 'measure_humidity', names: ['relativeHumidity', 'msRelativeHumidity'], decode: decodeHumidity },
];

function _setMeasured(device, cap, value) {
  try {
    const run = () => {
      const fn = typeof device.safeSetCapabilityValue === 'function'
        ? device.safeSetCapabilityValue.bind(device) : device.setCapabilityValue.bind(device);
      const p = fn(cap, value);
      return p && typeof p.catch === 'function' ? p.catch(() => {}) : p;
    };
    if (typeof device.hasCapability === 'function' && !device.hasCapability(cap)) {
      if (typeof device.addCapability !== 'function') { return; }
      Promise.resolve(device.addCapability(cap)).then(run).catch(() => {});
      return;
    }
    run();
  } catch (_e) { /* never break RX */ }
}

function _onMeasured(device, m, raw, how) {
  const v = m.decode(raw);
  try { device.log?.(`[P3468-TS020C] ${m.cap} ${how} raw=${raw} -> ${v === null ? 'ignored (invalid/dummy)' : v}`); } catch (_e) { /* log only */ }
  if (v === null) { return; }
  _setMeasured(device, m.cap, v);
}

/** Passive listeners on 0x0402 / 0x0405 (no TX). @returns {number} clusters listened to */
function attachMeasurements(device, zclNode) {
  if (!device || !isMeasCouple(device)) { return 0; }
  let n = 0;
  for (const m of MEAS) {
    const c = findCluster(zclNode, m.names);
    if (!c) { continue; }
    n += 1;
    c.on('attr.measuredValue', (raw) => { noteRx(device); _onMeasured(device, m, raw, 'report'); });
  }
  return n;
}

/**
 * One read of 0x0402 / 0x0405 measuredValue while the node is awake (a frame just came in),
 * at most once per 6 h per device. Never at boot: a sleeping TS020C cannot answer.
 * @returns {boolean} true when a read was started
 */
function readMeasurementsOnWake(device, zclNode) {
  try {
    if (!device || !isMeasCouple(device) || device._p3468MeasBusy) { return false; }
    const now = Date.now();
    if (device._p3468MeasReadTs && now - device._p3468MeasReadTs < MEAS_READ_COOLDOWN_MS) { return false; }
    const node = zclNode || device.zclNode;
    const jobs = [];
    for (const m of MEAS) {
      const c = findCluster(node, m.names);
      if (!c || typeof c.readAttributes !== 'function') { continue; }
      jobs.push(Promise.resolve()
        .then(() => c.readAttributes(['measuredValue']))
        .then((r) => { if (r && r.measuredValue !== undefined) { _onMeasured(device, m, r.measuredValue, 'read'); } })
        .catch((e) => { try { device.log?.(`[P3468-TS020C] ${m.cap} read failed: ${e && e.message}`); } catch (_e) { /* log only */ } }));
    }
    if (!jobs.length) { return false; }
    device._p3468MeasReadTs = now;
    device._p3468MeasBusy = true;
    Promise.all(jobs).catch(() => {}).then(() => { device._p3468MeasBusy = false; });
    return true;
  } catch (_e) {
    return false;
  }
}

/** Clears a motion state left over when no frame at all came for STALE_MOTION_MS. */
function staleMotionCheck(device, now = Date.now()) {
  try {
    // P3480: every TS020C (the typed manufacturer of the 2nd unit was never proven); pid-locked.
    if (!device || !isTs020c(device)) { return false; }
    const last = device._p3468LastRx || 0;
    if (now - last < STALE_MOTION_MS) { return false; }
    if (typeof device.getCapabilityValue !== 'function' || device.getCapabilityValue('alarm_motion') !== true) { return false; }
    try { device.log?.(`[P3468-TS020C] alarm_motion still on with no frame for ${Math.round((now - last) / 60000)} min: cleared (missed clear)`); } catch (_e) { /* log only */ }
    const fn = typeof device.safeSetCapabilityValue === 'function'
      ? device.safeSetCapabilityValue.bind(device) : device.setCapabilityValue.bind(device);
    const p = fn('alarm_motion', false);
    if (p && typeof p.catch === 'function') { p.catch(() => {}); }
    return true;
  } catch (_e) {
    return false;
  }
}

function _armStale(device) {
  try {
    const t = require('../utils/safe-timers');
    if (device._p3468StaleTimer) { t.safeClearTimeout(device, device._p3468StaleTimer); }
    device._p3468StaleTimer = t.safeSetTimeout(device, () => {
      device._p3468StaleTimer = null;
      if (!device._destroyed) { staleMotionCheck(device); }
    }, STALE_MOTION_MS + 1000);
    if (device._p3468StaleTimer && typeof device._p3468StaleTimer.unref === 'function') { device._p3468StaleTimer.unref(); }
  } catch (_e) { /* optional */ }
}

/** Any frame from the node: remember it, re-arm the single stale-motion timer. */
function noteRx(device) {
  if (!device || !isTs020c(device)) { return; }
  device._p3468LastRx = Date.now();
  _armStale(device);
}

/**
 * @returns {{ts020c:boolean, dp:boolean, lux:boolean, meas?:number}}
 */
function attach(device, zclNode) {
  const res = { ts020c: false, dp: false, lux: false };
  if (!device || !isTs020c(device)) { return res; }
  res.ts020c = true;
  const log = (m) => { try { if (typeof device.log === 'function') { device.log(m); } } catch (_e) { /* log only */ } };
  try {
    // P3438: one handshake right after init (the node is awake just after pairing).
    const fire = () => { if (!device._destroyed) { noteWake(device, zclNode, 'init'); } };
    const h = require('../utils/safe-timers').safeSetTimeout(device, fire, 1500);
    if (h && typeof h.unref === 'function') { h.unref(); }
  } catch (_e) { /* optional */ }
  try {
    res.dp = require('../tuya/PassiveDpRx').attach(device, (dp, raw) => {
      noteWake(device, zclNode, 'dp');
      const hit = decodeDp(dp, raw);
      if (!hit) { return; }
      log(`[P3401-TS020C] DP${dp} -> ${hit.capability} = ${hit.value}`);
      _set(device, hit.capability, hit.value);
    }) === true;
  } catch (_e) { res.dp = false; }
  try {
    // P3468: passive 0x0402 / 0x0405 listeners; a motion state restored at init gets the same
    // stale window (sensor quiet since before the restart).
    res.meas = attachMeasurements(device, zclNode);
    device._p3468LastRx = Date.now(); _armStale(device);
  } catch (_e) { res.meas = 0; }
  try {
    // P3480: a battery report is a frame too (re-arms the stale-motion window, heals a stale flag).
    const pc = findCluster(zclNode, ['powerConfiguration', 'genPowerCfg']);
    if (pc) {
      const onBat = () => { noteWake(device, zclNode, 'battery'); };
      pc.on('attr.batteryPercentageRemaining', onBat);
      pc.on('attr.batteryVoltage', onBat);
      res.bat = true;
    }
  } catch (_e) { res.bat = false; }
  const e002 = findE002(zclNode);
  if (e002) {
    res.lux = true;
    // 0xE001 is registered on our 0xE002 cluster as presenceKeepTime (Linptech radar name);
    // on TS020C the same attribute id carries illuminance (Z2M ts020cIlluminance).
    e002.on('attr.presenceKeepTime', (v) => {
      noteWake(device, zclNode, 'e002');
      const n = _num(v);
      if (!Number.isFinite(n)) { return; }
      log(`[P3401-TS020C] 0xE002/0xE001 illuminance = ${n}`);
      _set(device, 'measure_luminance', Math.max(0, n));
    });
  }
  return res;
}

module.exports = {
  PID, isTs020c, decodeDp, attach, findE002, noteWake,
  MEAS_COUPLES, STALE_MOTION_MS, MAGIC_RETRY_DELAYS_MS, scheduleMagicRetry, healOnRx, enrollOnWake, isMeasCouple, decodeTemperature, decodeHumidity,
  attachMeasurements, readMeasurementsOnWake, staleMotionCheck,
};
