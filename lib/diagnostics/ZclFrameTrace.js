'use strict';

/**
 * P3585 - ZclFrameTrace: optional ZCL frame trace + write observer wiring. OFF by default.
 *
 * Inspired by Gabriel Pedrosa Machado (gpmachado), MIT License, Copyright (c) 2025-2026 Gabriel
 * Pedrosa Machado: lib/zclDebug.js (setupZclDebug) and writeAttributesVerbose in
 * https://github.com/gpmachado/com.gpm.tuya (same file in com.gpm.moes and com.gpm.novadigital).
 * Re-implemented for this app (no code copied): his method is to capture the device under its vendor
 * hub with a sniffer, then compare with the "homey app run --remote" log run with ZCL_DEBUG on.
 * See docs/knowledge/KB/GPMACHADO_MIT_PATTERNS.md (section "Sniffer capture vs Homey log").
 *
 * Switches (any one turns the trace on):
 *  - app setting "zcl_debug_trace" = true (live: toggled by settings 'set' events)
 *  - environment variable ZCL_DEBUG = 1 / true / on / yes (homey app run)
 * When on, require('zigbee-clusters').debug(true) dumps every ZCL frame to the app log.
 * When off (default) nothing is called: zigbee-clusters is not even required.
 *
 * Also wires ZclUnsupportedGuard's write observer to DeviceDiagSnapshot's bounded ring of recent ZCL
 * writes (always on, a few bytes per device, no radio traffic). Never touches IAS/ZCL/DP detection and
 * never throws: every entry point is try/catch.
 */

const SETTING_KEY = 'zcl_debug_trace';
const ENV_KEY = 'ZCL_DEBUG';

const state = { on: false, installed: false, wired: false, source: 'off' };
const deps = { debug: null }; // tests inject a stub; default = require('zigbee-clusters').debug

function _truthy(v) {
  if (v === true) { return true; }
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'on' || s === 'yes';
}

function _debugFn() {
  if (typeof deps.debug === 'function') { return deps.debug; }
  return require('zigbee-clusters').debug;
}

/** @returns {boolean} true when the trace is currently on */
function isEnabled() { return state.on; }

/**
 * Switch the frame trace. debug(false) is only called when this module turned it on, so it never
 * disables a debug namespace somebody else enabled.
 * @param {boolean} flag
 * @param {string} [source] label for the log line
 * @param {Function} [log]
 * @returns {boolean} resulting state
 */
function setEnabled(flag, source, log) {
  try {
    const want = _truthy(flag);
    if (want === state.on) { return state.on; }
    if (want) {
      _debugFn()(true);
      state.on = true;
      state.source = source || 'manual';
    } else {
      _debugFn()(false);
      state.on = false;
      state.source = 'off';
    }
    if (typeof log === 'function') { log(`[ZCL-TRACE] ${state.on ? 'ON' : 'OFF'} (${source || 'manual'})`); }
  } catch (_e) { /* soft: a trace problem must never reach the app */ }
  return state.on;
}

/** Hook ZclUnsupportedGuard writes -> DeviceDiagSnapshot ring (idempotent). */
function wireWriteObserver() {
  if (state.wired) { return true; }
  try {
    const guard = require('../zigbee/ZclUnsupportedGuard');
    const DDS = require('./DeviceDiagSnapshot');
    if (typeof guard.onWrite !== 'function' || typeof DDS.recordZclWrite !== 'function') { return false; }
    guard.onWrite((evt) => {
      try {
        const writes = evt && Array.isArray(evt.writes) ? evt.writes : [];
        for (const w of writes) { DDS.recordZclWrite(evt.device, evt.ep, evt.cluster, w.attr, w.status); }
      } catch (_e) { /* soft */ }
    });
    state.wired = true;
  } catch (_e) { /* soft */ }
  return state.wired;
}

/**
 * Installed once from app.js onInit.
 * @param {Object} app Homey App (uses app.homey.settings and app.log)
 * @returns {{on:boolean,source:string}}
 */
function install(app) {
  if (state.installed) { return { on: state.on, source: state.source }; }
  state.installed = true;
  wireWriteObserver();
  try {
    const log = app && typeof app.log === 'function' ? app.log.bind(app) : null;
    const settings = app && app.homey && app.homey.settings;
    if (_truthy(process.env[ENV_KEY])) {
      setEnabled(true, 'env ZCL_DEBUG', log);
    } else if (settings && typeof settings.get === 'function' && _truthy(settings.get(SETTING_KEY))) {
      setEnabled(true, 'setting', log);
    }
    if (settings && typeof settings.on === 'function') {
      settings.on('set', (key) => {
        try {
          if (key !== SETTING_KEY) { return; }
          if (_truthy(process.env[ENV_KEY])) { return; } // env wins for the whole run
          setEnabled(settings.get(SETTING_KEY), 'setting', log);
        } catch (_e) { /* soft */ }
      });
    }
  } catch (_e) { /* soft */ }
  return { on: state.on, source: state.source };
}

/** Test helper: back to the pristine state. */
function _reset() { state.on = false; state.installed = false; state.wired = false; state.source = 'off'; deps.debug = null; }

module.exports = { install, setEnabled, isEnabled, wireWriteObserver, SETTING_KEY, ENV_KEY, _deps: deps, _reset, _state: state };
