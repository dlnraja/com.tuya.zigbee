'use strict';

/**
 * P3560 — Bastien runtime fallback diagnostic emitter
 *
 * Homey SDK3 matches Zigbee fingerprints statically from app.json at pairing time
 * (an installed app cannot mutate app.json at runtime). When a device on Zigbee Bastien
 * (com.dlnraja.tuya.zigbee.bastien) lands in a generic/fallback driver or reports an
 * unrecognized couple, this lightweight helper emits a structured [BASTIEN-UPSTREAM-SOURCE]
 * tag so tools/ci/bastien-source-from-upstream.js (and bastien-source-upstream.yml) can
 * automatically source the missing driver and/or couple from master or stable-v5.
 */

const BASTIEN_APP_ID = 'com.dlnraja.tuya.zigbee.bastien';
const UPSTREAM_SOURCES = Object.freeze(['master', 'stable-v5']);

function isBastienApp(appId) {
  return String(appId || '').trim() === BASTIEN_APP_ID;
}

function sanitizeToken(v) {
  return String(v || '').trim().replace(/[\s,|]+/g, '_');
}

function formatUpstreamSourceRequest({
  mfr,
  pid,
  currentDriver = 'unknown',
  prefer = UPSTREAM_SOURCES,
} = {}) {
  const cleanMfr = sanitizeToken(mfr);
  const cleanPid = sanitizeToken(pid);
  if (!cleanMfr || !cleanPid) {
    return null;
  }
  const cleanDriver = sanitizeToken(currentDriver) || 'unknown';
  const sources = Array.isArray(prefer) && prefer.length
    ? prefer.join(',')
    : UPSTREAM_SOURCES.join(',');
  return `[BASTIEN-UPSTREAM-SOURCE] mfr=${cleanMfr} pid=${cleanPid} current=${cleanDriver} prefer=${sources} action=source_from_master_or_stable`;
}

function logUpstreamSourceNeeded(logger, payload = {}) {
  const line = formatUpstreamSourceRequest(payload);
  if (!line) {
    return null;
  }
  if (typeof logger === 'function') {
    logger(line);
  } else if (logger && typeof logger.log === 'function') {
    logger.log(line);
  }
  return line;
}

module.exports = {
  BASTIEN_APP_ID,
  UPSTREAM_SOURCES,
  isBastienApp,
  formatUpstreamSourceRequest,
  logUpstreamSourceNeeded,
};
