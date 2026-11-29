'use strict';

/**
 * P3441: Tuya "inching" (auto-off pulse) for single-relay modules, e.g. WHD02 `_TZ3000_skueekg3`.
 * Facts (Z2M tuya.ts WHD02 inchingSwitch + lib/tuya.ts valueConverter.inchingSwitch, Tuya multiple switch
 * access standard): cluster 0xE000, command 0xFB setInchingSwitch, payload per endpoint is 3 raw bytes
 * [state, secs >> 8, secs & 0xff]; state 1 = enabled, 0 = disabled on endpoint 1. Always sent on EP1.
 * Own implementation; the Z2M expose is limited to TS0001, other WHD02 firmwares answer UNSUP and keep working.
 */

const CLUSTER_ID = 0xE000;
const CMD_ID = 0xFB;

/** @returns {Buffer} 3-byte payload for endpoint 1 */
function encode(enabled, seconds) {
  const s = Math.max(1, Math.min(65535, Math.round(Number(seconds) || 1)));
  return Buffer.from([enabled ? 1 : 0, (s >> 8) & 0xff, s & 0xff]);
}

/** Decode the 0xD003 "inching" attribute / payload (3 bytes per endpoint). */
function decode(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 3) { return null; }
  return { enabled: (buf[0] & 1) === 1, seconds: (buf[1] << 8) + buf[2] };
}

/**
 * Send the inching setting. Uses the registered tuyaE000 cluster command when it is known (cmdFB),
 * else a raw frame via the endpoint. Never throws.
 */
async function send(device, enabled, seconds) {
  const payload = encode(enabled, seconds);
  try {
    const ep = device && device.zclNode && device.zclNode.endpoints && device.zclNode.endpoints[1];
    if (!ep) { return false; }
    const c = ep.clusters && (ep.clusters.tuyaE000 || ep.clusters[CLUSTER_ID]);
    if (c && typeof c.cmdFB === 'function') {
      await c.cmdFB({ data: payload });
    } else if (typeof ep.sendFrame === 'function') {
      await ep.sendFrame(CLUSTER_ID, { frameControl: { clusterSpecific: true, manufacturerSpecific: false, disableDefaultResponse: false }, cmdId: CMD_ID, data: payload });
    } else {
      return false;
    }
    try { device.log?.(`[P3441-INCHING] ${enabled ? 'enabled' : 'disabled'} ${payload.readUInt16BE(1)} s`); } catch (_e) { /* log only */ }
    return true;
  } catch (e) {
    try { device.log?.('[P3441-INCHING] not applied:', e && e.message); } catch (_e) { /* log only */ }
    return false;
  }
}

module.exports = { CLUSTER_ID, CMD_ID, encode, decode, send };
