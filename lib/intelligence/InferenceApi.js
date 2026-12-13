'use strict';

/**
 * P3578 InferenceApi - app API handlers behind api.js (settings page "IoT inference").
 * Reads the per-device engines, edits overrides (app setting iot_inference_overrides_v1), records
 * feedback (iot_inference_feedback_v1) and exports a privacy-safe bundle (no IEEE / keys / emails /
 * device ids) that users can paste on GitHub or the forum.
 */

const U = require('./UserOverrides');
const { engineFor } = require('./index');

function allDevices(homey) {
  const out = [];
  try {
    const drivers = homey.drivers.getDrivers();
    for (const id of Object.keys(drivers)) {
      for (const d of Object.values(drivers[id].getDevices() || {})) { out.push(d); }
    }
  } catch (_e) { /* empty */ }
  return out;
}

function findDevice(homey, deviceId) {
  return allDevices(homey).find((d) => { try { return d.getId() === deviceId; } catch (_e) { return false; } }) || null;
}

function list(homey) {
  const devices = [];
  for (const d of allDevices(homey)) {
    const e = d._iotInference;
    if (!e) { continue; }
    const snap = e.getDiagnosticsSnapshot();
    if (!snap.clusters.length && !snap.dps.length && !snap.overrides.length) { continue; }
    let name = ''; let id = '';
    try { name = d.getName(); id = d.getId(); } catch (_e) { /* ignore */ }
    devices.push({ deviceId: id, name, snapshot: snap });
  }
  return {
    devices,
    overrides: homey.settings.get(U.OVERRIDES_KEY) || { v: 1, models: {}, devices: {} },
    feedbackCount: ((homey.settings.get(U.FEEDBACK_KEY) || {}).entries || []).length,
    disabled: homey.settings.get('iot_inference_disabled') === true,
  };
}

/** body: { scope: 'device'|'model', deviceId?, model?, rules } (rules = [] removes). */
function setOverrides(homey, body = {}) {
  const res = U.parseRules(body.rules === undefined ? [] : body.rules);
  if (res.errors.length) { return { ok: false, errors: res.errors }; }
  const st = homey.settings.get(U.OVERRIDES_KEY) || { v: 1, models: {}, devices: {} };
  st.models = st.models || {}; st.devices = st.devices || {};
  if (body.scope === 'device') {
    if (typeof body.deviceId !== 'string' || !findDevice(homey, body.deviceId)) { return { ok: false, errors: ['unknown deviceId'] }; }
    if (res.rules.length) { st.devices[body.deviceId] = res.rules; } else { delete st.devices[body.deviceId]; }
  } else if (body.scope === 'model') {
    if (typeof body.model !== 'string' || !/^[^|]{0,64}\|[^|]{1,32}$/.test(body.model)) { return { ok: false, errors: ['model must be "<manufacturerName>|<productId>" or "*|<productId>"'] }; }
    if (res.rules.length) { st.models[body.model] = res.rules; } else { delete st.models[body.model]; }
  } else {
    return { ok: false, errors: ['scope must be device or model'] };
  }
  if (Object.keys(st.models).length > 200 || Object.keys(st.devices).length > 500) { return { ok: false, errors: ['too many override entries'] }; }
  homey.settings.set(U.OVERRIDES_KEY, st);
  for (const d of allDevices(homey)) { if (d._iotInference) { d._iotInference.invalidateRules(); } }
  return { ok: true, rules: res.rules };
}

/** body: { deviceId, channel: 'dp:N' | 'cap:<id>@<src>', action: mask | unmask | auto } (P3581) */
function quarantine(homey, body = {}) {
  const d = findDevice(homey, body.deviceId);
  if (!d) { return { ok: false, error: 'unknown deviceId' }; }
  const e = engineFor(d);
  return e ? e.setQuarantine(body.channel, body.action) : { ok: false, error: 'engine unavailable' };
}

// P3581: optional, user-initiated, read-only capability provisioning (never a controllable cap).
const PROVISION_OK = /^(measure_[a-z0-9_]+|meter_[a-z0-9_]+|alarm_[a-z0-9_]+)$/;
async function provision(device, capability) {
  if (!PROVISION_OK.test(String(capability || ''))) { return 'refused: only measure_/meter_/alarm_ capabilities'; }
  try {
    if (device.hasCapability(capability)) { return 'already present'; }
    await device.addCapability(capability);
    return 'added';
  } catch (err) { return 'failed'; }
}

/** body: { deviceId, dp, verdict, capability?, divisor?, override?, note? } */
function feedback(homey, body = {}) {
  const d = findDevice(homey, body.deviceId);
  if (!d) { return { ok: false, error: 'unknown deviceId' }; }
  const e = engineFor(d);
  const r = e ? e.feedback(body) : { ok: false, error: 'engine unavailable' };
  if (r.ok) { homey.settings.set(U.FEEDBACK_KEY, U.pushFeedback(homey.settings.get(U.FEEDBACK_KEY), r.entry)); }
  if (r.ok && body.provision === true && body.verdict === 'confirm' && r.entry.capability) {
    return provision(d, r.entry.capability).then((p) => Object.assign({}, r, { provision: p }));
  }
  return r;
}

function exportBundle(homey, appVersion) {
  const l = list(homey);
  return U.anonymize({
    kind: 'iot-community-profile', v: 2, app: appVersion || null, ts: new Date().toISOString().slice(0, 10),
    devices: l.devices.map((x) => x.snapshot),
    modelPriors: homey.settings.get('iot_inference_model_priors_v1') || {},
    models: (l.overrides && l.overrides.models) || {},
    feedback: (homey.settings.get(U.FEEDBACK_KEY) || {}).entries || [],
  });
}

module.exports = { list, setOverrides, feedback, quarantine, provision, exportBundle, allDevices };
