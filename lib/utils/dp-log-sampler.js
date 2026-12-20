'use strict';
// P3065: per-DP receive log volume. Full lines when developer_debug_mode is on (app settings);
// otherwise log the first 3 frames of each DP, value changes (rate-limited per P3649 for
// continuous analog streams), and every 50th repeat, with the raw payload truncated to 96 chars.
// Diagnostic counts stay exact in stats.count.
const MAX_RAW = 96;
// P3649: continuous analog streams (e.g. 3-4 Hz dB sound sensors) change value on every frame.
// Allow up to MAX_CHANGES_PER_WINDOW immediate change logs per MIN_CHANGE_LOG_MS window so
// discrete state flips (a -> b -> a) still log immediately, while 3-4 Hz analog bursts stay quiet.
const MIN_CHANGE_LOG_MS = 5000;
const MAX_CHANGES_PER_WINDOW = 2;

function formatRaw(rawDisplay, verbose) {
  let s;
  try { s = JSON.stringify(rawDisplay); } catch (_e) { s = String(rawDisplay); }
  if (s === undefined) {s = String(rawDisplay);}
  if (!verbose && s.length > MAX_RAW) {s = `${s.slice(0, MAX_RAW)}...(+${s.length - MAX_RAW})`;}
  return s;
}

function bufReplacer(_k, v) {
  if (v && v.type === 'Buffer' && Array.isArray(v.data)) {
    try { return `hex:${Buffer.from(v.data).toString('hex')}`; } catch (_e) { return v; }
  }
  return v;
}

// Compact one-line JSON for frame logs: Buffers as hex, truncated unless verbose (verbose = historical output).
function compact(value, verbose) {
  if (verbose) {
    try { return JSON.stringify(value); } catch (_e) { return String(value); }
  }
  let s;
  try { s = Buffer.isBuffer(value) ? `hex:${value.toString('hex')}` : JSON.stringify(value, bufReplacer); } catch (_e) { s = String(value); }
  if (s === undefined) {s = String(value);}
  return s.length > MAX_RAW ? `${s.slice(0, MAX_RAW)}...(+${s.length - MAX_RAW})` : s;
}

function shouldLogDp(stats, raw, verbose) {
  if (verbose) {return true;}
  const changed = stats.lastRaw !== raw;
  stats.lastRaw = raw;
  return changed || stats.count <= 3 || stats.count % 50 === 0;
}

function isVerbose(device) {
  try { return !!(device && device.homey && device.homey.app && device.homey.app.developerDebugMode); } catch (_e) { return false; }
}

// P3065: duplicate-suppressed lines are by definition unchanged values; log the
// first 3 per DP then every 50th (with a count) unless verbose. Bounded: DP ids <= 255.
function shouldLogDup(owner, dp, verbose) {
  if (verbose || !owner) {return true;}
  const m = owner._p3065DupLogN || (owner._p3065DupLogN = Object.create(null));
  const k = String(dp).slice(0, 8);
  if (!(k in m) && Object.keys(m).length >= 256) {owner._p3065DupLogN = Object.create(null); return true;}
  const n = (m[k] || 0) + 1;
  owner._p3065DupLogN[k] = n;
  return n <= 3 || n % 50 === 0;
}

// P3065: generic per-key sampler for repetitive informational lines (first 3, then every
// 50th) unless verbose. Separate bounded map (<=256 keys) from shouldLogDup.
function shouldLogSampled(owner, key, verbose) {
  if (verbose || !owner) {return true;}
  let m = owner._p3065LogKeyN;
  if (!m) {m = Object.create(null); try { owner._p3065LogKeyN = m; } catch (_e) { return true; }}
  const k = String(key).slice(0, 48);
  if (!(k in m) && Object.keys(m).length >= 256) {m = Object.create(null); owner._p3065LogKeyN = m;}
  const n = (m[k] || 0) + 1;
  m[k] = n;
  return n <= 3 || n % 50 === 0;
}

// P3065 + P3649: change-aware per-key sampler for frame/DP receive lines: log when the
// signature changes up to MAX_CHANGES_PER_WINDOW per MIN_CHANGE_LOG_MS (prevents 3-4 Hz
// analog dB stdout storms while preserving discrete state transitions), else first 3 then
// every 50th. Bounded (<=256 keys, signatures cut to 128 chars) and never throws.
function shouldLogChange(owner, key, sig, verbose, nowMs) {
  if (verbose || !owner) {return true;}
  try {
    let m = owner._p3065LogChg;
    if (!m) {m = Object.create(null); owner._p3065LogChg = m;}
    const k = String(key).slice(0, 48);
    const s = String(sig).slice(0, 128);
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (!(k in m) && Object.keys(m).length >= 256) {m = Object.create(null); owner._p3065LogChg = m;}
    const e = m[k];
    if (!e) {m[k] = { s, n: 1, winStart: now, chgInWin: 0 }; return true;}
    if (e.s !== s) {
      e.s = s;
      if (now - (e.winStart || 0) >= MIN_CHANGE_LOG_MS) {
        e.winStart = now;
        e.chgInWin = 1;
        e.n = 1;
        return true;
      }
      e.chgInWin = (e.chgInWin || 0) + 1;
      if (e.chgInWin <= MAX_CHANGES_PER_WINDOW) {
        e.n = 1;
        return true;
      }
      e.n += 1;
      return false;
    }
    e.n += 1;
    return e.n <= 3 || e.n % 50 === 0;
  } catch (_e) { return true; }
}

// P3065: signature of a Tuya frame for change detection: dp + datatype + data, without the
// sequence number (which changes on every frame and would defeat repeat detection).
function frameSig(frame) {
  try {
    if (frame && typeof frame === 'object' && 'dp' in frame) {
      return compact({ dp: frame.dp, datatype: frame.datatype, data: frame.data !== undefined ? frame.data : frame.value }, false);
    }
  } catch (_e) { /* fall through */ }
  return compact(frame, false);
}

module.exports = {
  formatRaw,
  compact,
  shouldLogDp,
  isVerbose,
  shouldLogDup,
  shouldLogSampled,
  shouldLogChange,
  frameSig,
  MAX_RAW,
  MIN_CHANGE_LOG_MS,
  MAX_CHANGES_PER_WINDOW,
};
