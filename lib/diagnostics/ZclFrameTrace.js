'use strict';

/**
 * P3585 / P3589 - ZclFrameTrace: optional, BOUNDED ZCL frame trace + write observer wiring.
 *
 * Inspired by Gabriel Pedrosa Machado (gpmachado), MIT License, Copyright (c) 2025-2026 Gabriel
 * Pedrosa Machado: lib/zclDebug.js (setupZclDebug) and writeAttributesVerbose in
 * https://github.com/gpmachado/com.gpm.tuya (same file in com.gpm.moes and com.gpm.novadigital).
 * Re-implemented for this app (no code copied): his method is to capture the device under its vendor
 * hub with a sniffer, then compare with the "homey app run --remote" log run with ZCL_DEBUG on.
 * See docs/knowledge/KB/GPMACHADO_MIT_PATTERNS.md (section "Sniffer capture vs Homey log").
 *
 * Switches (any one turns the trace on):
 *  - app setting "zcl_debug_trace" (Settings page > Developer Settings > "ZCL frame trace"), live:
 *    toggled by settings 'set' events, no restart. true = on, false = off, never set = app default.
 *  - environment variable ZCL_DEBUG = 1 / true / on / yes (homey app run), no auto-off.
 * App default (P3589): OFF everywhere except the Bastien app (manifest id ends with ".bastien"),
 * where it is ON so his Homey can be debugged remotely. The default is written to the setting at
 * start so the settings page shows the real state.
 *
 * P3589 bounds (so a default-on trace cannot hurt a Homey):
 *  - only the "zigbee-clusters" debug namespace is enabled (not "*"), via zigbee-clusters.debug();
 *  - every line goes through a rate limited sink: max RATE_MAX_LINES per RATE_WINDOW_MS, line capped
 *    at MAX_LINE chars, a "[ZCL-TRACE] dropped N" summary per window; a storm (STORM_DROPPED dropped in
 *    one window) switches the trace off;
 *  - lines are redacted (IEEE / MAC / 128-bit keys / IPv4 replaced) before they reach the app log;
 *  - auto-off AUTO_OFF_MS (72 h) after it was switched on (setting "zcl_debug_trace_until"); flip the
 *    toggle off and on to re-arm. The sink is mandatory: if it cannot be installed the trace is not
 *    enabled (except with the ZCL_DEBUG env of a developer run).
 * When off nothing is hooked: zigbee-clusters is not even required.
 *
 * Also wires ZclUnsupportedGuard's write observer to DeviceDiagSnapshot's bounded ring of recent ZCL
 * writes (always on, a few bytes per device, no radio traffic). Never touches IAS/ZCL/DP detection and
 * never throws: every entry point is try/catch.
 */

const SETTING_KEY = 'zcl_debug_trace';
const UNTIL_KEY = 'zcl_debug_trace_until';
const ENV_KEY = 'ZCL_DEBUG';
const NAMESPACE = 'zigbee-clusters*';
const AUTO_OFF_MS = 72 * 3600 * 1000;
const RATE_WINDOW_MS = 10 * 1000;
const RATE_MAX_LINES = 100;
const STORM_DROPPED = 2000;
const MAX_LINE = 400;
const MAX_TIMER_MS = 2147483647;
const BASTIEN_ID_RE = /\.bastien$/;

const state = { on: false, installed: false, wired: false, source: 'off', app: null, log: null, timer: null, sink: null, forced: false };
const stats = { emitted: 0, dropped: 0, windowStart: 0, windowCount: 0, windowDropped: 0 };
// tests inject stubs: debug (zigbee-clusters.debug), debugLib (the "debug" module instance), now, setTimeout, clearTimeout
const deps = { debug: null, debugLib: null, now: null, setTimeout: null, clearTimeout: null };

function _truthy(v) {
  if (v === true) { return true; }
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'on' || s === 'yes';
}

function _now() { return typeof deps.now === 'function' ? deps.now() : Date.now(); }

function _debugFn() {
  if (typeof deps.debug === 'function') { return deps.debug; }
  return require('zigbee-clusters').debug;
}

/** The "debug" module instance zigbee-clusters logs through (it may be hoisted or nested). */
function _debugLib() {
  if (deps.debugLib) { return deps.debugLib; }
  const path = require('path');
  const base = path.dirname(require.resolve('zigbee-clusters'));
  return require(require.resolve('debug', { paths: [base] }));
}

/** @returns {boolean} true when this app id is the Bastien app (trace default ON) */
function defaultOnFor(manifestId) { return BASTIEN_ID_RE.test(String(manifestId || '')); }

// ANSI colour codes (ESC [ ... m) added by the debug lib; built from the char code so no control char sits in a regex literal (no-control-regex)
const ANSI_SGR_RE = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g');

/** Replace anything that could identify a device, a network or a LAN before it is logged. */
function redact(text) {
  return String(text == null ? '' : text)
    .replace(ANSI_SGR_RE, '')
    .replace(/\b[0-9a-f]{32}\b/gi, '<key>')
    .replace(/\b(?:[0-9a-f]{2}[:-]){5,7}[0-9a-f]{2}\b/gi, '<mac>')
    .replace(/\b(?:0x)?[0-9a-f]{16}\b/gi, '<ieee>')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '<ip>');
}

function _emit(line) {
  if (typeof state.log === 'function') { state.log(line); } else { console.log(line); }
}

/** Rate limited, redacted, size capped sink for the debug lib. Never throws. */
function _sinkLine(...args) {
  try {
    const now = _now();
    if (now - stats.windowStart >= RATE_WINDOW_MS) {
      if (stats.windowDropped > 0) { _emit('[ZCL-TRACE] dropped ' + stats.windowDropped + ' lines (rate limit ' + RATE_MAX_LINES + '/' + (RATE_WINDOW_MS / 1000) + 's)'); }
      stats.windowStart = now; stats.windowCount = 0; stats.windowDropped = 0;
    }
    if (stats.windowCount >= RATE_MAX_LINES) {
      stats.windowDropped++; stats.dropped++;
      if (stats.windowDropped >= STORM_DROPPED) { _stop('storm: ' + stats.windowDropped + ' lines dropped in one window', true); }
      return;
    }
    stats.windowCount++; stats.emitted++;
    let s = redact(require('util').format(...args));
    if (s.length > MAX_LINE) { s = s.slice(0, MAX_LINE) + '...'; }
    _emit('[ZCL-FRAME] ' + s);
  } catch (_e) { /* soft */ }
}

function _installSink() {
  if (state.sink) { return true; }
  try {
    const lib = _debugLib();
    if (!lib || typeof lib !== 'function' && typeof lib !== 'object') { return false; }
    state.sink = { lib, prev: lib.log, had: Object.prototype.hasOwnProperty.call(lib, 'log') };
    lib.log = _sinkLine;
    stats.windowStart = 0; stats.windowCount = 0; stats.windowDropped = 0;
    return true;
  } catch (_e) { state.sink = null; return false; }
}

function _removeSink() {
  try {
    if (state.sink) {
      if (state.sink.had) { state.sink.lib.log = state.sink.prev; } else { delete state.sink.lib.log; }
    }
  } catch (_e) { /* soft */ }
  state.sink = null;
}

/** @returns {boolean} true when the trace is currently on */
function isEnabled() { return state.on; }

function _clearTimer() {
  if (state.timer != null) {
    try { (typeof deps.clearTimeout === 'function' ? deps.clearTimeout : clearTimeout)(state.timer); } catch (_e) { /* soft */ }
    state.timer = null;
  }
}

function _settings() { return state.app && state.app.homey && state.app.homey.settings; }

function _saveOff(reason) {
  try {
    const st = _settings();
    if (st && typeof st.set === 'function') { st.set(SETTING_KEY, false); st.set(UNTIL_KEY, 0); }
  } catch (_e) { /* soft */ }
  if (typeof state.log === 'function') { state.log('[ZCL-TRACE] switched OFF in settings: ' + reason); }
}

/** Switch off, optionally persisting false in the settings (auto-off / storm). */
function _stop(reason, persist) {
  setEnabled(false, reason, state.log);
  _clearTimer();
  if (persist) { _saveOff(reason); }
}

function _armTimer(until) {
  _clearTimer();
  if (!(until > 0)) { return; }
  const delay = Math.max(1000, Math.min(until - _now(), MAX_TIMER_MS));
  const set = typeof deps.setTimeout === 'function' ? deps.setTimeout : setTimeout;
  state.timer = set(() => {
    state.timer = null;
    if (!state.on || state.forced) { return; }
    if (_now() >= until) { _stop('auto-off after ' + Math.round(AUTO_OFF_MS / 3600000) + ' h (toggle off/on to re-arm)', true); } else { _armTimer(until); }
  }, delay);
  if (state.timer && typeof state.timer.unref === 'function') { state.timer.unref(); }
}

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
    if (typeof log === 'function') { state.log = log; }
    if (want === state.on) { return state.on; }
    if (want) {
      const envRun = /^env/.test(String(source || ''));
      if (!_installSink() && !envRun) {
        if (typeof log === 'function') { log('[ZCL-TRACE] not enabled: rate limited sink unavailable'); }
        return false;
      }
      _debugFn()(true, NAMESPACE);
      state.on = true;
      state.source = source || 'manual';
    } else {
      _debugFn()(false);
      state.on = false;
      state.source = 'off';
      _removeSink();
    }
    if (typeof log === 'function') { log('[ZCL-TRACE] ' + (state.on ? 'ON' : 'OFF') + ' (' + (source || 'manual') + ')'); }
  } catch (_e) { /* soft: a trace problem must never reach the app */ }
  return state.on;
}

/** Start a fresh AUTO_OFF_MS window (setting zcl_debug_trace_until) and its timer. */
function _arm() {
  const until = _now() + AUTO_OFF_MS;
  try { const st = _settings(); if (st && typeof st.set === 'function') { st.set(UNTIL_KEY, until); } } catch (_e) { /* soft */ }
  _armTimer(until);
  return until;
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

/** Start-up decision from the stored setting (and the per-app default). */
function _applyAtStart(settings, log) {
  const raw = settings.get(SETTING_KEY);
  const unset = raw === undefined || raw === null || raw === '';
  const want = unset ? !!state.defaultOn : _truthy(raw);
  if (unset && typeof settings.set === 'function') { try { settings.set(SETTING_KEY, want); } catch (_e) { /* soft */ } }
  if (!want) { return; }
  const until = Number(settings.get(UNTIL_KEY));
  if (until > 0 && _now() >= until) { _saveOff('72 h window elapsed before start (toggle off/on to re-arm)'); return; }
  setEnabled(true, unset ? 'app default' : 'setting', log);
  if (state.on) { if (until > 0) { _armTimer(until); } else { _arm(); } }
}

/** Live settings handler: toggling needs no restart. */
function _onSet(key, log) {
  const settings = _settings();
  if (key !== SETTING_KEY || !settings) { return; }
  if (state.forced) { return; } // env wins for the whole run
  const v = settings.get(SETTING_KEY);
  if (_truthy(v)) {
    if (state.on) { return; }
    setEnabled(true, 'setting', log);
    if (state.on) { _arm(); }
  } else {
    _stop('setting', false);
    try { if (typeof settings.set === 'function' && Number(settings.get(UNTIL_KEY)) !== 0) { settings.set(UNTIL_KEY, 0); } } catch (_e) { /* soft */ }
  }
}

/**
 * Installed once from app.js onInit.
 * @param {Object} app Homey App (uses app.homey.settings, app.homey.manifest.id and app.log)
 * @returns {{on:boolean,source:string}}
 */
function install(app) {
  if (state.installed) { return { on: state.on, source: state.source }; }
  state.installed = true;
  wireWriteObserver();
  try {
    const log = app && typeof app.log === 'function' ? app.log.bind(app) : null;
    const settings = app && app.homey && app.homey.settings;
    state.app = app || null;
    state.log = log;
    state.defaultOn = defaultOnFor(app && app.homey && app.homey.manifest && app.homey.manifest.id);
    if (_truthy(process.env[ENV_KEY])) {
      state.forced = true;
      setEnabled(true, 'env ZCL_DEBUG', log);
    } else if (settings && typeof settings.get === 'function') {
      _applyAtStart(settings, log);
    }
    if (settings && typeof settings.on === 'function') {
      settings.on('set', (key) => { try { _onSet(key, log); } catch (_e) { /* soft */ } });
    }
  } catch (_e) { /* soft */ }
  return { on: state.on, source: state.source };
}

/** @returns {{on:boolean,source:string,emitted:number,dropped:number,defaultOn:boolean}} */
function getStatus() {
  return { on: state.on, source: state.source, emitted: stats.emitted, dropped: stats.dropped, defaultOn: !!state.defaultOn };
}

/** Test helper: back to the pristine state. */
function _reset() {
  _clearTimer(); _removeSink();
  state.on = false; state.installed = false; state.wired = false; state.source = 'off'; state.app = null; state.log = null; state.forced = false; state.defaultOn = false;
  stats.emitted = 0; stats.dropped = 0; stats.windowStart = 0; stats.windowCount = 0; stats.windowDropped = 0;
  deps.debug = null; deps.debugLib = null; deps.now = null; deps.setTimeout = null; deps.clearTimeout = null;
}

module.exports = {
  install, setEnabled, isEnabled, wireWriteObserver, getStatus, defaultOnFor, redact,
  SETTING_KEY, UNTIL_KEY, ENV_KEY, NAMESPACE, AUTO_OFF_MS, RATE_WINDOW_MS, RATE_MAX_LINES, STORM_DROPPED, MAX_LINE,
  _deps: deps, _reset, _state: state, _sinkLine,
};
