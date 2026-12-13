'use strict';

/**
 * P3578 lib/intelligence - local IoT adaptive inference & auto-discovery (see
 * docs/knowledge/KB/IOT_INFERENCE_ENGINE.md). Entry points used by the rest of the app:
 *   attach(device, opts)                 TuyaZigbeeDevice onNodeInit wrap (all Zigbee devices)
 *   observeDp(device, dp, value, type)   UnknownDPLogger (every unmapped DP, all bases)
 *   applyUserOverride(device, dp, value) DP pipelines (user override beats the driver mapping)
 *   onDeviceOverridesSetting(device, s)  onSettings wrap for the optional 'iot_dp_overrides' setting
 * Never throws, zero TX unless a probe is due on a wake frame.
 */

const { IotInferenceEngine, killed } = require('./IotInferenceEngine');
const U = require('./UserOverrides');

function engineFor(device, opts) {
  if (!device || typeof device !== 'object') { return null; }
  if (!device._iotInference) {
    try { device._iotInference = new IotInferenceEngine(device, opts || {}); } catch (_e) { return null; }
  }
  return device._iotInference;
}

function attach(device, opts = {}) {
  try {
    if (!device || killed(device)) { return null; }
    const existing = device._iotInference;
    if (existing && existing._installed) { return existing; }
    let getClusterClass = opts.getClusterClass;
    if (!getClusterClass) {
      getClusterClass = (id) => { try { return require('zigbee-clusters').Cluster.getCluster(id) || null; } catch (_e) { return null; } };
    }
    let wrapHandleFrame = opts.wrapHandleFrame;
    if (!wrapHandleFrame) {
      try { wrapHandleFrame = require('../utils/BidirectionalButtonState').wrapHandleFrame; } catch (_e) { wrapHandleFrame = null; }
    }
    const e = existing || engineFor(device, Object.assign({}, opts, { getClusterClass, wrapHandleFrame }));
    if (!e) { return null; }
    if (existing) { Object.assign(e.opts, opts, { getClusterClass, wrapHandleFrame }); e.zclNode = opts.zclNode || e.zclNode; e.injector.zclNode = e.zclNode; e.injector.getClusterClass = getClusterClass; }
    e._installed = e.install(opts.node);
    return e;
  } catch (_e) {
    return null;
  }
}

function observeDp(device, dp, value, datatype) {
  try { const e = engineFor(device); return e ? e.observeDp(dp, value, datatype) : null; } catch (_e) { return null; }
}

function applyUserOverride(device, dp, value) {
  try {
    if (!device || killed(device)) { return false; }
    const e = engineFor(device);
    return e ? e.applyUserOverride(dp, value) : false;
  } catch (_e) { return false; }
}

/** Parse + store the optional per-device text setting. Returns { rules, errors }. */
function onDeviceOverridesSetting(device, text) {
  const res = U.parseRules(text);
  try {
    const r = device.setStoreValue(U.DEVICE_KEY, JSON.stringify(res.rules));
    if (r && typeof r.catch === 'function') { r.catch(() => {}); }
    const e = engineFor(device);
    if (e) { e.ruleErrors = res.errors.slice(0, 8); e.invalidateRules(); }
    if (res.errors.length) { device.log(`[IOT-AI] P3578 iot_dp_overrides: ${  res.errors.slice(0, 3).join('; ')}`); }
  } catch (_e) { /* never blocks settings */ }
  return res;
}

function snapshot(device) { const e = device && device._iotInference; return e ? e.getDiagnosticsSnapshot() : null; }

module.exports = { attach, observeDp, applyUserOverride, onDeviceOverridesSetting, snapshot, engineFor, IotInferenceEngine, UserOverrides: U };
