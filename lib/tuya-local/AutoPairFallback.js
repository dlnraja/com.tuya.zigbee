'use strict';

/**
 * Forum 140352 #2384/#2390: one-click pairing returned zero devices although a
 * Tuya device was visible on the LAN. Fallbacks, in order:
 *  1. direct IoT cloud lookup of the devices discovered on the LAN;
 *  2. a previously saved Smart Life QR session.
 */
async function recoverAutoPair(driver, auth, devRes, matched, AuthClass) {
  let devices = matched.devices || [];
  let result = matched;
  let region = auth.region;
  let current = auth;

  if (!devices.some((d) => d.local_key) && typeof auth.getDeviceDetailsById === 'function') {
    const recovered = new Map();
    const candidates = devices.filter((d) => d && d.id && !d.local_key).slice(0, 20);
    for (const d of candidates) {
      const detail = await auth.getDeviceDetailsById(d.id);
      if (detail && detail.local_key) {
        recovered.set(String(d.id), {
          ...d, ...detail,
          ip: d.ip || detail.ip,
          version: d.version,
          discovered: d.discovered,
          orphan_lan: false,
        });
      }
    }
    if (recovered.size) {
      devices = devices.map((d) => recovered.get(String(d.id)) || d);
      const known = new Set((devRes.devices || []).map((d) => String(d.id)));
      const added = [...recovered.keys()].filter((id) => !known.has(id)).length;
      result = { ...result, devices, cloud_count: (result.cloud_count || 0) + added };
      driver.log(`[TuyaLocal] one-click auto-pair: recovered ${  recovered.size  } device(s) by direct cloud lookup`);
    }
  }

  if (!devices.some((d) => d.local_key)) {
    const session = typeof driver._loadSharingSession === 'function' ? driver._loadSharingSession() : null;
    if (session) {
      try {
        const sharing = AuthClass.fromSharingSession(session, { log: driver });
        sharing.onSharingSessionUpdate = (sess) => driver._saveSharingSession(sess);
        const shared = await sharing.getDevicesWithLocalKeys();
        if (shared && shared.success && Array.isArray(shared.devices)) {
          const { matchCloudToLan } = require('./TuyaPairingOrchestrator');
          const lan = devices.filter((d) => d && d.discovered);
          const rematched = matchCloudToLan(shared.devices, lan);
          if (rematched.some((d) => d.local_key)) {
            current = sharing;
            devices = rematched;
            result = { ...result, devices, cloud_count: shared.devices.length };
            region = 'smartlife';
            driver.log(`[TuyaLocal] one-click auto-pair: Smart Life fallback returned ${  rematched.filter((d) => d.local_key).length  } device(s)`);
          }
        }
      } catch (err) {
        driver.log('[TuyaLocal] one-click Smart Life fallback failed:', err && err.name ? err.name : 'error');
      }
    }
  }

  let message;
  if (!devices.some((d) => d.local_key)) {
    const trace = Array.isArray(auth._deviceListTrace) ? auth._deviceListTrace : devRes.trace || [];
    const codes = [...new Set(trace
      .map((t) => String(t).match(/=error:(-?\d+)$/))
      .filter(Boolean)
      .map((m) => m[1]))];
    message = `Tuya IoT Platform returned no device with a Local Key (region: ${  auth.region || 'eu'
       }${codes.length ? `, Tuya error: ${  codes.join('/')}` : ''  }). `
      + `Link your Smart Life account to the cloud project (Devices > Link App Account) in the same data center, `
      + `or use Smart Life Login below (QR scan).`;
  }
  return { auth: current, matched: { ...result, devices }, region, message };
}

module.exports = { recoverAutoPair };
